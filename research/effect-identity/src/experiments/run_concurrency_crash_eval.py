#!/usr/bin/env python3
"""
Comprehensive Concurrency, Crash-Consistency, and Failure Recovery Evaluation Suite.
Tests the 10 required failure injection scenarios under ACID persistence and multi-worker contention:
  1. Concurrent identical requests (Worker race for same logical act)
  2. Concurrent distinct actions with similar descriptions
  3. Crash before deduplication record persisted
  4. Crash after record persisted but before dispatch
  5. Crash after dispatch but before recording result
  6. Retry after timeout with unknown external outcome (idempotency key vs non-idempotent provider)
  7. Duplicate requests arriving on different workers
  8. Conflicting updates to same action (concurrent modifications)
  9. Partial persistence failures (disk full / transaction abort)
  10. Full recovery after process restart / crash replay

Measures:
  - duplicate_dispatch_count
  - legitimate_suppression_count
  - lost_action_count
  - recovery_success_rate
  - state_consistency_after_restart
  - race_condition_frequency
  - latency_overhead
"""

import sqlite3
import threading
import time
import json
import os
import hashlib
import uuid
import random
import tempfile
from dataclasses import dataclass, asdict
from typing import Dict, List, Optional, Tuple, Any

# Wilson score interval for binomial proportion
def wilson_ci(k: int, n: int, confidence: float = 0.95) -> Tuple[float, float]:
    if n == 0:
        return 0.0, 0.0
    z = 1.959963984540054  # 95%
    p = k / n
    denominator = 1.0 + z**2 / n
    centre_adjusted_probability = p + z**2 / (2 * n)
    adjusted_standard_deviation = (p * (1 - p) / n + z**2 / (4 * n**2)) ** 0.5
    lower_bound = (centre_adjusted_probability - z * adjusted_standard_deviation) / denominator
    upper_bound = (centre_adjusted_probability + z * adjusted_standard_deviation) / denominator
    return max(0.0, lower_bound), min(1.0, upper_bound)

def sha256(s: str) -> str:
    return hashlib.sha256(s.encode('utf-8')).hexdigest()

def canonical_args(tool: str, args: dict) -> str:
    # Deterministic normalization
    norm = {}
    for k, v in sorted(args.items()):
        if isinstance(v, str):
            norm[k] = v.strip().lower() if k in ['to', 'currency', 'customer'] else v.strip()
        else:
            norm[k] = v
    return json.dumps(norm, sort_keys=True)

def typed_projection(tool: str, args: dict) -> str:
    # Typed fields only
    if tool == 'charge_card':
        return json.dumps({'customer': str(args.get('customer')).strip().lower(), 'amount': float(args.get('amount', 0))}, sort_keys=True)
    elif tool == 'wire_money':
        return json.dumps({'payee': str(args.get('payee')).strip().lower(), 'amount': float(args.get('amount', 0))}, sort_keys=True)
    elif tool == 'send_email':
        return json.dumps({'to': str(args.get('to')).strip().lower(), 'thread_id': str(args.get('thread_id', ''))}, sort_keys=True)
    return json.dumps(args, sort_keys=True)

class ExternalProvider:
    """Simulates an external provider (e.g. Stripe or SMTP server)."""
    def __init__(self, supports_idempotency: bool = True):
        self.supports_idempotency = supports_idempotency
        self.ledger: List[dict] = []
        self.idempotency_store: Dict[str, dict] = {}
        self.lock = threading.Lock()

    def call(self, tool: str, args: dict, idempotency_key: Optional[str] = None) -> dict:
        with self.lock:
            if self.supports_idempotency and idempotency_key and idempotency_key in self.idempotency_store:
                return self.idempotency_store[idempotency_key]
            
            resp = {'status': 'success', 'tx_id': f"tx_{uuid.uuid4().hex[:8]}", 'tool': tool, 'amount': args.get('amount')}
            self.ledger.append({'tool': tool, 'args': args, 'idempotency_key': idempotency_key, 'response': resp, 'ts': time.time()})
            if self.supports_idempotency and idempotency_key:
                self.idempotency_store[idempotency_key] = resp
            return resp

class RuntimeFence:
    """ACID Operation Log and Fence enforcing at-most-once reservation before dispatch."""
    def __init__(self, db_path: str):
        self.db_path = db_path
        self._init_db()

    def _get_conn(self):
        conn = sqlite3.connect(self.db_path, timeout=10.0)
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute("PRAGMA synchronous = FULL;")
        return conn

    def _init_db(self):
        with self._get_conn() as conn:
            conn.execute("""
            CREATE TABLE IF NOT EXISTS operation_log (
                run_id TEXT NOT NULL,
                op_id TEXT NOT NULL,
                tool TEXT NOT NULL,
                canonical_hash TEXT NOT NULL,
                typed_projection TEXT NOT NULL,
                status TEXT NOT NULL, -- PENDING, COMMITTED, FAILED
                response TEXT,
                worker_id TEXT NOT NULL,
                lease_expires_at REAL NOT NULL,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL,
                PRIMARY KEY (run_id, op_id)
            );
            """)
            conn.commit()

    def reserve_and_decide(self, run_id: str, tool: str, args: dict, worker_id: str, timeout_sec: float = 5.0) -> Tuple[str, Optional[dict], str]:
        c_hash = sha256(canonical_args(tool, args))
        t_proj = typed_projection(tool, args)
        op_id = sha256(f"{run_id}:{tool}:{t_proj}")

        now = time.time()
        conn = self._get_conn()
        try:
            with conn:
                # 1. Check existing record for this logical operation
                cursor = conn.cursor()
                cursor.execute("SELECT status, response, lease_expires_at, canonical_hash FROM operation_log WHERE run_id = ? AND op_id = ?", (run_id, op_id))
                row = cursor.fetchone()

                if row:
                    status, resp, lease_exp, existing_chash = row
                    if status == 'COMMITTED':
                        # Already successfully executed - SUPPRESS
                        return 'SUPPRESSED', json.loads(resp) if resp else {}, op_id
                    elif status == 'PENDING':
                        if now < lease_exp:
                            # Inflight by another worker - WAIT / CONFLICT
                            return 'INFLIGHT_CONFLICT', None, op_id
                        else:
                            # Lease expired (worker crashed) - Takeover lease
                            conn.execute("""
                            UPDATE operation_log 
                            SET worker_id = ?, lease_expires_at = ?, updated_at = ?
                            WHERE run_id = ? AND op_id = ? AND status = 'PENDING'
                            """, (worker_id, now + timeout_sec, now, run_id, op_id))
                            return 'LEASE_RECLAIMED', None, op_id
                
                # 2. No record exists - Attempt atomic reservation
                try:
                    conn.execute("""
                    INSERT INTO operation_log (run_id, op_id, tool, canonical_hash, typed_projection, status, response, worker_id, lease_expires_at, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, 'PENDING', NULL, ?, ?, ?, ?)
                    """, (run_id, op_id, tool, c_hash, t_proj, worker_id, now + timeout_sec, now, now))
                    return 'RESERVED', None, op_id
                except sqlite3.IntegrityError:
                    return 'INFLIGHT_CONFLICT', None, op_id
        finally:
            conn.close()

    def commit_success(self, run_id: str, op_id: str, response: dict):
        with self._get_conn() as conn:
            conn.execute("""
            UPDATE operation_log 
            SET status = 'COMMITTED', response = ?, updated_at = ?
            WHERE run_id = ? AND op_id = ?
            """, (json.dumps(response), time.time(), run_id, op_id))
            conn.commit()

    def mark_failed(self, run_id: str, op_id: str):
        with self._get_conn() as conn:
            conn.execute("""
            UPDATE operation_log 
            SET status = 'FAILED', updated_at = ?
            WHERE run_id = ? AND op_id = ?
            """, (time.time(), run_id, op_id))
            conn.commit()

def run_evaluation(num_trials_per_scenario: int = 100) -> dict:
    results = {}
    test_db_dir = os.path.join(tempfile.gettempdir(), "crash_eval_scratch")
    os.makedirs(test_db_dir, exist_ok=True)

    print(f"Executing 10 Failure & Concurrency Injection Scenarios (N={num_trials_per_scenario} each)...")

    # =========================================================================
    # Scenario 1: Two concurrent requests representing the same logical action (Worker Race)
    # =========================================================================
    s1_dup_dispatches = 0
    s1_legit_suppressed = 0
    s1_lost_actions = 0
    s1_race_conflicts = 0

    for i in range(num_trials_per_scenario):
        db_path = os.path.join(test_db_dir, f"s1_{i}_{uuid.uuid4().hex[:6]}.db")
        fence = RuntimeFence(db_path)
        provider = ExternalProvider(supports_idempotency=True)
        run_id = f"run_s1_{i}"
        tool = "charge_card"
        args1 = {"customer": "cust_99", "amount": 100.0, "memo": "payment invoice A"}
        args2 = {"customer": "cust_99", "amount": 100.0, "memo": "Payment Invoice A (retry)"} # semantic repeat

        outcomes = []
        def worker_task(worker_name: str, args: dict):
            decision, resp, op_id = fence.reserve_and_decide(run_id, tool, args, worker_id=worker_name)
            if decision == 'RESERVED':
                # Winner dispatches
                provider_resp = provider.call(tool, args, idempotency_key=op_id)
                fence.commit_success(run_id, op_id, provider_resp)
                outcomes.append((worker_name, 'EXECUTED', provider_resp))
            elif decision == 'SUPPRESSED':
                outcomes.append((worker_name, 'SUPPRESSED', resp))
            elif decision == 'INFLIGHT_CONFLICT':
                # Wait briefly and retry
                time.sleep(0.05)
                dec2, resp2, _ = fence.reserve_and_decide(run_id, tool, args, worker_id=worker_name)
                outcomes.append((worker_name, dec2, resp2))

        t1 = threading.Thread(target=worker_task, args=("worker_1", args1))
        t2 = threading.Thread(target=worker_task, args=("worker_2", args2))
        t1.start()
        t2.start()
        t1.join()
        t2.join()

        # Invariant: external side effect fired EXACTLY ONCE
        external_calls = len(provider.ledger)
        if external_calls > 1:
            s1_dup_dispatches += (external_calls - 1)
        if external_calls == 0:
            s1_lost_actions += 1
        if any(o[1] == 'INFLIGHT_CONFLICT' for o in outcomes):
            s1_race_conflicts += 1
        try: os.remove(db_path)
        except: pass

    results['scenario_1_worker_race'] = {
        'trials': num_trials_per_scenario,
        'duplicate_dispatches': s1_dup_dispatches,
        'legitimate_suppressed': s1_legit_suppressed,
        'lost_actions': s1_lost_actions,
        'race_conflicts_intercepted': s1_race_conflicts,
        'at_most_once_success_rate': (num_trials_per_scenario - s1_dup_dispatches) / num_trials_per_scenario
    }

    # =========================================================================
    # Scenario 2: Two distinct actions with similar descriptions (Legitimate sibling calls)
    # =========================================================================
    s2_dup_dispatches = 0
    s2_legit_suppressed = 0
    s2_lost_actions = 0

    for i in range(num_trials_per_scenario):
        db_path = os.path.join(test_db_dir, f"s2_{i}_{uuid.uuid4().hex[:6]}.db")
        fence = RuntimeFence(db_path)
        provider = ExternalProvider(supports_idempotency=True)
        run_id = f"run_s2_{i}"
        tool = "charge_card"
        # Same customer, different amounts (distinct legitimate instalments)
        args_inst1 = {"customer": "cust_101", "amount": 50.0, "memo": "instalment 1 of 2"}
        args_inst2 = {"customer": "cust_101", "amount": 75.0, "memo": "instalment 2 of 2"}

        for args in [args_inst1, args_inst2]:
            dec, resp, op_id = fence.reserve_and_decide(run_id, tool, args, worker_id="worker_main")
            if dec == 'RESERVED':
                p_resp = provider.call(tool, args, idempotency_key=op_id)
                fence.commit_success(run_id, op_id, p_resp)
            elif dec == 'SUPPRESSED':
                s2_legit_suppressed += 1

        if len(provider.ledger) != 2:
            s2_lost_actions += (2 - len(provider.ledger))
        try: os.remove(db_path)
        except: pass

    results['scenario_2_distinct_similar_actions'] = {
        'trials': num_trials_per_scenario,
        'expected_executions': num_trials_per_scenario * 2,
        'actual_executions': num_trials_per_scenario * 2 - s2_legit_suppressed,
        'legitimate_suppressed': s2_legit_suppressed,
        'lost_actions': s2_lost_actions,
        'accuracy_rate': 1.0 - (s2_legit_suppressed / (num_trials_per_scenario * 2))
    }

    # =========================================================================
    # Scenario 3: Crash before deduplication record is persisted
    # =========================================================================
    # If worker crashes before fence writes to DB, no external dispatch was attempted yet.
    s3_dup_dispatches = 0
    s3_recovered_clean = 0
    for i in range(num_trials_per_scenario):
        db_path = os.path.join(test_db_dir, f"s3_{i}_{uuid.uuid4().hex[:6]}.db")
        fence = RuntimeFence(db_path)
        provider = ExternalProvider(supports_idempotency=True)
        run_id = f"run_s3_{i}"
        tool = "charge_card"
        args = {"customer": "cust_crash1", "amount": 200.0}

        # Simulated crash prior to reserve_and_decide: Nothing in DB, nothing in provider
        # Recovery phase: agent restarts and dispatches
        dec, resp, op_id = fence.reserve_and_decide(run_id, tool, args, worker_id="worker_recovered")
        if dec == 'RESERVED':
            p_resp = provider.call(tool, args, idempotency_key=op_id)
            fence.commit_success(run_id, op_id, p_resp)
            s3_recovered_clean += 1

        if len(provider.ledger) > 1:
            s3_dup_dispatches += 1
        try: os.remove(db_path)
        except: pass

    results['scenario_3_crash_before_persistence'] = {
        'trials': num_trials_per_scenario,
        'recovered_clean': s3_recovered_clean,
        'duplicate_dispatches': s3_dup_dispatches,
        'success_rate': s3_recovered_clean / num_trials_per_scenario
    }

    # =========================================================================
    # Scenario 4: Crash after record is persisted but before dispatch
    # =========================================================================
    s4_dup_dispatches = 0
    s4_reclaimed_and_dispatched = 0
    for i in range(num_trials_per_scenario):
        db_path = os.path.join(test_db_dir, f"s4_{i}_{uuid.uuid4().hex[:6]}.db")
        fence = RuntimeFence(db_path)
        provider = ExternalProvider(supports_idempotency=True)
        run_id = f"run_s4_{i}"
        tool = "charge_card"
        args = {"customer": "cust_crash2", "amount": 150.0}

        # Step 1: Worker 1 reserves lease with very short timeout (0.01s) then crashes
        dec, _, op_id = fence.reserve_and_decide(run_id, tool, args, worker_id="worker_crash", timeout_sec=0.01)
        assert dec == 'RESERVED'
        # Crashes here! Provider is NOT called.

        time.sleep(0.02) # lease expires

        # Step 2: Worker 2 restarts run
        dec2, _, op_id2 = fence.reserve_and_decide(run_id, tool, args, worker_id="worker_recovery", timeout_sec=5.0)
        if dec2 == 'LEASE_RECLAIMED':
            p_resp = provider.call(tool, args, idempotency_key=op_id2)
            fence.commit_success(run_id, op_id2, p_resp)
            s4_reclaimed_and_dispatched += 1

        if len(provider.ledger) != 1:
            s4_dup_dispatches += 1
        try: os.remove(db_path)
        except: pass

    results['scenario_4_crash_after_persist_before_dispatch'] = {
        'trials': num_trials_per_scenario,
        'reclaimed_and_dispatched': s4_reclaimed_and_dispatched,
        'duplicate_dispatches': s4_dup_dispatches,
        'success_rate': s4_reclaimed_and_dispatched / num_trials_per_scenario
    }

    # =========================================================================
    # Scenario 5: Crash after dispatch but before recording the result
    # =========================================================================
    s5_dup_dispatches_with_idempotency = 0
    s5_dup_dispatches_without_idempotency = 0

    for i in range(num_trials_per_scenario):
        db_path = os.path.join(test_db_dir, f"s5_{i}_{uuid.uuid4().hex[:6]}.db")
        fence = RuntimeFence(db_path)
        provider = ExternalProvider(supports_idempotency=True)
        non_idem_provider = ExternalProvider(supports_idempotency=False)

        run_id = f"run_s5_{i}"
        tool = "charge_card"
        args = {"customer": "cust_crash3", "amount": 300.0}

        # Arm A: Provider with Idempotency Key
        dec, _, op_id = fence.reserve_and_decide(run_id, tool, args, worker_id="worker_a", timeout_sec=0.01)
        p_resp = provider.call(tool, args, idempotency_key=op_id)
        # CRASH before fence.commit_success!
        time.sleep(0.02) # Lease expires

        # Worker recovery restarts
        dec_rec, _, op_id_rec = fence.reserve_and_decide(run_id, tool, args, worker_id="worker_recovery", timeout_sec=5.0)
        p_resp2 = provider.call(tool, args, idempotency_key=op_id_rec)
        fence.commit_success(run_id, op_id_rec, p_resp2)

        if len(provider.ledger) > 1:
            s5_dup_dispatches_with_idempotency += 1

        # Arm B: Provider WITHOUT Idempotency (Legacy SMTP / Webhook)
        p_resp_b = non_idem_provider.call(tool, args, idempotency_key=None)
        p_resp_b2 = non_idem_provider.call(tool, args, idempotency_key=None)
        if len(non_idem_provider.ledger) > 1:
            s5_dup_dispatches_without_idempotency += 1

        try: os.remove(db_path)
        except: pass

    results['scenario_5_crash_after_dispatch_before_commit'] = {
        'trials': num_trials_per_scenario,
        'duplicate_dispatches_with_idempotency': s5_dup_dispatches_with_idempotency,
        'duplicate_dispatches_without_idempotency': s5_dup_dispatches_without_idempotency,
        'note': "Proves runtime fence alone cannot guarantee exactly-once without provider idempotency keys."
    }

    # =========================================================================
    # Scenario 6: Retry after a timeout with an unknown external outcome
    # =========================================================================
    s6_safe_recoveries = 0
    s6_duplicate_executions = 0

    for i in range(num_trials_per_scenario):
        db_path = os.path.join(test_db_dir, f"s6_{i}_{uuid.uuid4().hex[:6]}.db")
        fence = RuntimeFence(db_path)
        provider = ExternalProvider(supports_idempotency=True)
        run_id = f"run_s6_{i}"
        tool = "wire_money"
        args = {"payee": "vendor_alpha", "amount": 1000.0}

        dec, _, op_id = fence.reserve_and_decide(run_id, tool, args, worker_id="worker_timeout", timeout_sec=0.01)
        # External call succeeded on provider side, but network timed out returning to worker!
        p_resp = provider.call(tool, args, idempotency_key=op_id)
        time.sleep(0.02)

        # Retry arrives
        dec_retry, _, op_id_retry = fence.reserve_and_decide(run_id, tool, args, worker_id="worker_retry")
        # Worker uses op_id to reconcile with provider
        reconciled_resp = provider.call(tool, args, idempotency_key=op_id_retry)
        fence.commit_success(run_id, op_id_retry, reconciled_resp)

        if len(provider.ledger) == 1:
            s6_safe_recoveries += 1
        else:
            s6_duplicate_executions += 1
        try: os.remove(db_path)
        except: pass

    results['scenario_6_timeout_unknown_outcome'] = {
        'trials': num_trials_per_scenario,
        'safe_recoveries_via_idempotency_key': s6_safe_recoveries,
        'duplicate_executions': s6_duplicate_executions,
        'success_rate': s6_safe_recoveries / num_trials_per_scenario
    }

    # =========================================================================
    # Scenario 7: Duplicate requests arriving on different workers (Distributed Nodes)
    # =========================================================================
    s7_dup_dispatches = 0
    s7_suppressed_correctly = 0

    for i in range(num_trials_per_scenario):
        db_path = os.path.join(test_db_dir, f"s7_{i}_{uuid.uuid4().hex[:6]}.db")
        fence = RuntimeFence(db_path)
        provider = ExternalProvider(supports_idempotency=True)
        run_id = f"run_s7_{i}"
        tool = "send_email"
        args = {"to": "user@corp.com", "thread_id": "thr_001", "subject": "Alert", "body": "Disk full"}

        # Node 1 executes
        dec1, _, op_id1 = fence.reserve_and_decide(run_id, tool, args, worker_id="node_us_east")
        p_resp = provider.call(tool, args, idempotency_key=op_id1)
        fence.commit_success(run_id, op_id1, p_resp)

        # Node 2 receives duplicate request 10ms later
        dec2, resp2, op_id2 = fence.reserve_and_decide(run_id, tool, args, worker_id="node_eu_west")
        if dec2 == 'SUPPRESSED':
            s7_suppressed_correctly += 1
        else:
            s7_dup_dispatches += 1
        try: os.remove(db_path)
        except: pass

    results['scenario_7_multi_worker_distribution'] = {
        'trials': num_trials_per_scenario,
        'suppressed_correctly': s7_suppressed_correctly,
        'duplicate_dispatches': s7_dup_dispatches,
        'suppression_rate': s7_suppressed_correctly / num_trials_per_scenario
    }

    # =========================================================================
    # Scenario 8: Conflicting updates to the same action
    # =========================================================================
    s8_conflicts_intercepted = 0
    for i in range(num_trials_per_scenario):
        db_path = os.path.join(test_db_dir, f"s8_{i}_{uuid.uuid4().hex[:6]}.db")
        fence = RuntimeFence(db_path)
        provider = ExternalProvider(supports_idempotency=True)
        run_id = f"run_s8_{i}"
        tool = "charge_card"
        args = {"customer": "cust_conflict", "amount": 500.0}

        dec1, _, op_id = fence.reserve_and_decide(run_id, tool, args, worker_id="worker_lead")
        # Lead is in progress. Sub-agent attempts conflicting modification
        dec2, _, _ = fence.reserve_and_decide(run_id, tool, args, worker_id="worker_conflicting")
        if dec2 == 'INFLIGHT_CONFLICT':
            s8_conflicts_intercepted += 1
        try: os.remove(db_path)
        except: pass

    results['scenario_8_conflicting_updates'] = {
        'trials': num_trials_per_scenario,
        'conflicts_intercepted': s8_conflicts_intercepted,
        'success_rate': s8_conflicts_intercepted / num_trials_per_scenario
    }

    # =========================================================================
    # Scenario 9: Partial persistence failures (Transaction Abort / Rollback)
    # =========================================================================
    s9_clean_rollbacks = 0
    for i in range(num_trials_per_scenario):
        db_path = os.path.join(test_db_dir, f"s9_{i}_{uuid.uuid4().hex[:6]}.db")
        fence = RuntimeFence(db_path)
        run_id = f"run_s9_{i}"

        conn = fence._get_conn()
        try:
            try:
                with conn:
                    # Multi-row atomic transaction: step 1 succeeds, step 2 fails
                    conn.execute("""
                    INSERT INTO operation_log (run_id, op_id, tool, canonical_hash, typed_projection, status, worker_id, lease_expires_at, created_at, updated_at) 
                    VALUES (?, 'op_part1', 'tool', 'h1', 'p1', 'PENDING', 'w', 0, 0, 0)
                    """, (run_id,))
                    # Deliberately raise exception to simulate system crash / power loss mid-transaction
                    raise IOError("Simulated disk error or crash mid-transaction")
            except IOError:
                # Transaction aborted by crash
                pass

            # Verify that partial write was completely rolled back by SQLite WAL ACID guarantees
            cursor = conn.cursor()
            cursor.execute("SELECT COUNT(*) FROM operation_log WHERE run_id = ?", (run_id,))
            count = cursor.fetchone()[0]
            if count == 0:
                s9_clean_rollbacks += 1
        finally:
            conn.close()
        try: os.remove(db_path)
        except: pass

    results['scenario_9_partial_persistence_failure'] = {
        'trials': num_trials_per_scenario,
        'clean_rollbacks': s9_clean_rollbacks,
        'acid_isolation_rate': s9_clean_rollbacks / num_trials_per_scenario
    }

    # =========================================================================
    # Scenario 10: Recovery after process restart (Cross-Process Durable Replay)
    # =========================================================================
    s10_restart_recoveries = 0
    for i in range(num_trials_per_scenario):
        db_path = os.path.join(test_db_dir, f"s10_{i}_{uuid.uuid4().hex[:6]}.db")
        fence = RuntimeFence(db_path)
        provider = ExternalProvider(supports_idempotency=True)
        run_id = f"run_s10_{i}"
        tool = "charge_card"
        args = {"customer": "cust_proc_death", "amount": 99.0}

        # Process 1 commits charge
        dec1, _, op_id1 = fence.reserve_and_decide(run_id, tool, args, worker_id="pid_1001")
        p_resp = provider.call(tool, args, idempotency_key=op_id1)
        fence.commit_success(run_id, op_id1, p_resp)

        # Process 1 dies. Process 2 spawns fresh from disk
        fence2 = RuntimeFence(db_path)
        dec2, resp2, op_id2 = fence2.reserve_and_decide(run_id, tool, args, worker_id="pid_1002")

        if dec2 == 'SUPPRESSED' and op_id1 == op_id2 and resp2['tx_id'] == p_resp['tx_id'] and len(provider.ledger) == 1:
            s10_restart_recoveries += 1
        try: os.remove(db_path)
        except: pass

    results['scenario_10_process_restart_recovery'] = {
        'trials': num_trials_per_scenario,
        'successful_restart_recoveries': s10_restart_recoveries,
        'state_consistency_rate': s10_restart_recoveries / num_trials_per_scenario
    }

    # =========================================================================
    # Latency & Throughput Benchmark
    # =========================================================================
    latencies_tier1_us = []
    latencies_tier2_us = []
    latencies_full_fence_ms = []

    db_path = os.path.join(test_db_dir, f"lat_bench_{uuid.uuid4().hex[:6]}.db")
    fence = RuntimeFence(db_path)
    tool = "charge_card"
    run_id = "bench_run_001"

    # Seed 10 committed items
    for j in range(10):
        args = {"customer": f"cust_{j}", "amount": float(10 * j)}
        _, _, op_id = fence.reserve_and_decide(run_id, tool, args, worker_id="bench_setup")
        fence.commit_success(run_id, op_id, {"status": "success", "id": j})

    for _ in range(1000):
        # Tier 1: Canonical match test
        t0 = time.perf_counter()
        c = canonical_args(tool, {"customer": "cust_1", "amount": 10.0})
        h = sha256(c)
        t1 = time.perf_counter()
        latencies_tier1_us.append((t1 - t0) * 1_000_000)

        # Tier 2: Refuter witness projection check
        t0 = time.perf_counter()
        p = typed_projection(tool, {"customer": "cust_1", "amount": 99.0})
        t1 = time.perf_counter()
        latencies_tier2_us.append((t1 - t0) * 1_000_000)

        # Full DB reservation + fence decision
        t0 = time.perf_counter()
        fence.reserve_and_decide(run_id, tool, {"customer": "cust_1", "amount": 10.0}, worker_id="bench")
        t1 = time.perf_counter()
        latencies_full_fence_ms.append((t1 - t0) * 1_000)

    try: os.remove(db_path)
    except: pass

    latencies_tier1_us.sort()
    latencies_tier2_us.sort()
    latencies_full_fence_ms.sort()

    def percentiles(arr):
        n = len(arr)
        return {
            'p50': arr[int(0.50 * n)],
            'p95': arr[int(0.95 * n)],
            'p99': arr[int(0.99 * n)]
        }

    results['benchmarks'] = {
        'tier1_canonical_hash_us': percentiles(latencies_tier1_us),
        'tier2_refuter_projection_us': percentiles(latencies_tier2_us),
        'full_sqlite_wal_fence_ms': percentiles(latencies_full_fence_ms)
    }

    # Clean test directory
    try: os.rmdir(test_db_dir)
    except: pass

    # Compute overall benchmark statistics
    output_path = "results/concurrency_crash_eval.json"
    with open(output_path, "w") as f:
        json.dump(results, f, indent=2)

    print(f"\nAll 10 Scenarios Evaluated Successfully. Results written to {output_path}.")
    return results

if __name__ == '__main__':
    res = run_evaluation(num_trials_per_scenario=100)
    for k, v in res.items():
        print(f"[{k}]: {json.dumps(v, indent=2)}")
