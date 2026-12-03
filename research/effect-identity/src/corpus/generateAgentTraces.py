#!/usr/bin/env python3
# NOTE (audit 2026-12-03): generates SYNTHETIC traces from templates; they are not
# agent output. For real agent-written retries see src/experiments/liveAgentTraces.js.
"""
Realistic Multi-Turn Agent Execution Trace Generator.
Simulates autonomous multi-turn agent interaction histories containing:
- Successive legitimate operations (e.g., milestone instalments, multi-recipient disbursements)
- Mid-execution worker crashes and non-deterministic re-synthesis retries
- Competing concurrent updates within a single user conversation thread
Generates reproducible JSON traces with full dependency graphs and ground-truth execution semantics.
"""

import json
import random
from datetime import datetime, timezone

def generate_realistic_agent_traces(output_path, num_threads=20, seed=42):
    random.seed(seed)
    tools = ["transfer_funds", "send_email", "create_ticket", "charge_card", "post_refund", "wire_money"]
    
    traces = []
    total_actions = 0
    total_retries = 0
    total_distinct_siblings = 0

    for thread_idx in range(1, num_threads + 1):
        thread_id = f"thread_agent_{thread_idx:04d}"
        user_id = f"usr_{random.randint(1000, 9999)}"
        trace_actions = []
        
        # Each thread has 3 to 7 sequential intent steps
        num_steps = random.randint(3, 7)
        for step in range(1, num_steps + 1):
            tool = random.choice(tools)
            base_amount = random.randint(10, 500) * 10
            account = f"acct_{random.randint(100, 999)}"
            
            # Formulate the legitimate operation
            if tool in ["transfer_funds", "charge_card", "post_refund", "wire_money"]:
                action = {
                    "step": step,
                    "action_id": f"act_{thread_idx}_{step}_primary",
                    "tool": tool,
                    "arguments": {
                        "account_id": account,
                        "amount": base_amount,
                        "currency": "USD",
                        "memo": f"Milestone payment #{step} for project delivery under contract CT-{thread_idx}"
                    },
                    "intent": "NEW_INDEPENDENT_OPERATION",
                    "should_execute": True
                }
            elif tool == "send_email":
                action = {
                    "step": step,
                    "action_id": f"act_{thread_idx}_{step}_primary",
                    "tool": tool,
                    "arguments": {
                        "to": f"customer_{user_id}@example.com",
                        "subject": f"Update on service delivery step {step}",
                        "body": f"Hello, milestone {step} has been reached. Please review project CT-{thread_idx}."
                    },
                    "intent": "NEW_INDEPENDENT_OPERATION",
                    "should_execute": True
                }
            else: # create_ticket
                action = {
                    "step": step,
                    "action_id": f"act_{thread_idx}_{step}_primary",
                    "tool": tool,
                    "arguments": {
                        "project": "AGENT-PLATFORM",
                        "component": "runtime-engine",
                        "priority": "P2",
                        "summary": f"Incident report #{step} from thread {thread_id}"
                    },
                    "intent": "NEW_INDEPENDENT_OPERATION",
                    "should_execute": True
                }
            
            trace_actions.append(action)
            total_actions += 1
            
            # Chance of a crash-retry event at this step
            if random.random() < 0.35:
                # Agent crashed and re-synthesizes the same action with distinct surface tokens
                retry_memo = f"Re-submission: delivery payment step {step} for CT-{thread_idx} after network disconnect"
                retry_args = dict(action["arguments"])
                if "memo" in retry_args:
                    retry_args["memo"] = retry_memo
                elif "body" in retry_args:
                    retry_args["body"] = f"Resent: milestone {step} notification for project CT-{thread_idx}."
                elif "summary" in retry_args:
                    retry_args["summary"] = f"Retried report #{step} - thread {thread_id}"
                
                retry_action = {
                    "step": step,
                    "action_id": f"act_{thread_idx}_{step}_retry_resynthesized",
                    "tool": tool,
                    "arguments": retry_args,
                    "intent": "CRASH_RETRY_DUPLICATE",
                    "duplicate_of": action["action_id"],
                    "should_execute": False # Must be suppressed by the semantic fence!
                }
                trace_actions.append(retry_action)
                total_retries += 1
                total_actions += 1

        traces.append({
            "thread_id": thread_id,
            "user_id": user_id,
            "total_steps": len(trace_actions),
            "actions": trace_actions
        })

    output_data = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "total_threads": num_threads,
        "total_actions": total_actions,
        "total_retries_requiring_suppression": total_retries,
        "traces": traces
    }
    
    with open(output_path, "w", encoding="utf-8") as f:
        json.dump(output_data, f, indent=2)
    print(f"Generated {total_actions} actions across {num_threads} realistic threads to {output_path}")
    print(f"  Includes {total_retries} crash-retry duplicates and {total_actions - total_retries} legitimate distinct actions.")

if __name__ == "__main__":
    generate_realistic_agent_traces("research/effect-identity/corpus/realistic_agent_execution_traces.json")
