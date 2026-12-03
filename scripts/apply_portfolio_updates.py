#!/usr/bin/env python3
"""
Automated Portfolio Deployment Script
Applies all staged improvements to GitHub (descriptions, topics, READMEs, profile repo)
once approved by the user.
"""

import subprocess
import os
import sys

USER = "Sivaguru-2008"

METADATA_UPDATES = {
    "agent-runtime": {
        "description": "Deterministic execution engine and side-effect safety runtime for autonomous AI agents.",
        "topics": ["ai-agents", "runtime", "idempotency", "event-sourcing", "distributed-systems", "typescript", "fastify", "nextjs"]
    },
    "network-compliance": {
        "description": "ConfigIQ: Deterministic multi-vendor network security compliance auditor (SIH 2026). Normalizes Cisco, Juniper, Fortinet, Arista, and SONiC configs to an offline baseline with exact line-level CIS audits.",
        "topics": ["network-security", "cis-benchmarks", "compliance-as-code", "cisco", "juniper", "fortinet", "arista", "sonic", "air-gapped", "python"]
    },
    "UniKV": {
        "description": "UniKV: Unified KV cache compression with joint token-channel allocation and speculative verification.",
        "topics": ["kv-cache", "llm-inference", "quantization", "speculative-decoding", "deep-learning", "pytorch"]
    },
    "aura": {
        "description": "AURA: Clinical intelligence copilot with quantum-classical evidence fusion, finite-shot calibrated doubt, and conformal safety. Fully offline.",
        "topics": ["medical-ai", "conformal-prediction", "quantum-machine-learning", "qiskit", "pennylane", "offline-ai", "fastapi"]
    },
    "zipp-commerce": {
        "description": "Production-grade quick-commerce platform featuring layered Node.js/Express architecture, ACID order transactions, and stolen-token replay detection.",
        "topics": ["nodejs", "express", "mongodb", "redis", "distributed-transactions", "idempotency", "jwt-authentication"]
    }
}

def run_cmd(cmd):
    print(f"Executing: {' '.join(cmd)}")
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        print(f"Error: {res.stderr.strip()}")
    else:
        print(f"Success: {res.stdout.strip() or 'OK'}")
    return res

def apply_metadata():
    print("=== Step 1: Updating Repository Metadata (Descriptions & Topics) ===")
    for repo, meta in METADATA_UPDATES.items():
        print(f"\nUpdating {repo}...")
        cmd = ["gh", "repo", "edit", f"{USER}/{repo}", "--description", meta["description"]]
        run_cmd(cmd)
        
        # Add topics
        for topic in meta["topics"]:
            cmd_topic = ["gh", "repo", "edit", f"{USER}/{repo}", "--add-topic", topic]
            run_cmd(cmd_topic)

def create_profile_repo():
    print("\n=== Step 2: Creating Profile Repository (Sivaguru-2008/Sivaguru-2008) ===")
    # Check if exists
    res = subprocess.run(["gh", "repo", "view", f"{USER}/{USER}"], capture_output=True, text=True)
    if res.returncode != 0:
        print(f"Creating public repository {USER}/{USER}...")
        run_cmd(["gh", "repo", "create", f"{USER}/{USER}", "--public", "--description", "Engineering Portfolio & Profile"])
    
    # Push profile README
    profile_dir = "profile"
    if os.path.exists(os.path.join(profile_dir, "README.md")):
        print("Pushing profile README...")
        os.chdir(profile_dir)
        run_cmd(["git", "init"])
        run_cmd(["git", "checkout", "-B", "main"])
        run_cmd(["git", "add", "README.md"])
        run_cmd(["git", "commit", "-m", "docs: initialize premium engineering portfolio profile"])
        run_cmd(["git", "remote", "remove", "origin"])
        run_cmd(["git", "remote", "add", "origin", f"https://github.com/{USER}/{USER}.git"])
        run_cmd(["git", "push", "-u", "origin", "main"])
        os.chdir("..")

def push_staged_readmes():
    print("\n=== Step 3: Staged README Deployment ===")
    print("Staged files ready for deployment:")
    print("1. staged_repos/UniKV/README.md -> Sivaguru-2008/UniKV")
    print("2. staged_repos/zipp-commerce/README.md -> Sivaguru-2008/zipp-commerce")
    print("3. staged_repos/network-compliance/README.md -> Sivaguru-2008/network-compliance")

if __name__ == "__main__":
    print("Portfolio deployment script ready.")
    print("Run with: python scripts/apply_portfolio_updates.py --apply")
    if len(sys.argv) > 1 and sys.argv[1] == "--apply":
        apply_metadata()
        create_profile_repo()
        push_staged_readmes()
