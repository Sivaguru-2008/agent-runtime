"""Cross-encoder and NLI scores for every corpus pair (TMLR revision, baseline).

Each tool call is serialised exactly as in the dense-embedding baseline
("tool: <name>\\n<JSON args>"), and both calls are read jointly by a
cross-encoder, so the model can attend across the two calls (unlike a
bi-encoder embedding, which compares two independently computed vectors).

  stsb-roberta-large      cross-encoder/stsb-roberta-large: STS-B regression,
                          sigmoid score in [0, 1].
  nli-deberta-v3-large    cross-encoder/nli-deberta-v3-large: mutual entailment,
                          min(P(entail | a, b), P(entail | b, a)). Two calls denote
                          the same act only if each entails the other.

Scores go to corpus/scores-crossencoder.jsonl; model revisions and library
versions to corpus/scores-crossencoder.meta.json. Evaluation through the
judges' pipeline is src/experiments/crossEncoderBaseline.js --evaluate.

    python src/experiments/crossEncoderScores.py

Runs on CPU in about ten minutes; no API calls. Models are downloaded from the
Hugging Face Hub on first use.
"""
import json
import os
import sys
import time

import torch
import transformers
import sentence_transformers
from sentence_transformers import CrossEncoder

BASE = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
PAIRS = os.path.join(BASE, "corpus", "pairs.jsonl")
OUT = os.path.join(BASE, "corpus", "scores-crossencoder.jsonl")
META = os.path.join(BASE, "corpus", "scores-crossencoder.meta.json")

STS = "cross-encoder/stsb-roberta-large"
NLI = "cross-encoder/nli-deberta-v3-large"


def text(tool, args):
    # Same serialisation as embeddingBaseline.js: JSON.stringify without spaces.
    return f"tool: {tool}\n" + json.dumps(args, separators=(",", ":"), ensure_ascii=False)


def revision(model_id):
    from huggingface_hub import HfApi
    try:
        return HfApi().model_info(model_id).sha
    except Exception as e:  # offline: record that it is unknown rather than guess
        return f"unknown ({type(e).__name__})"


def main():
    torch.manual_seed(0)
    pairs = [json.loads(l) for l in open(PAIRS, encoding="utf-8") if l.strip()]
    a = [text(p["tool"], p["a"]) for p in pairs]
    b = [text(p["tool"], p["b"]) for p in pairs]
    t0 = time.time()

    sts = CrossEncoder(STS, device="cpu")
    sts_scores = sts.predict(list(zip(a, b)), batch_size=16, show_progress_bar=True)
    print(f"{STS}: {len(pairs)} pairs in {time.time() - t0:.0f}s", flush=True)

    nli = CrossEncoder(NLI, device="cpu")
    id2label = {int(k): v.lower() for k, v in nli.model.config.id2label.items()}
    ent = next(i for i, v in id2label.items() if v.startswith("entail"))
    soft = torch.nn.Softmax(dim=-1)
    fwd = nli.predict(list(zip(a, b)), batch_size=16, show_progress_bar=True, apply_softmax=False, convert_to_tensor=True)
    bwd = nli.predict(list(zip(b, a)), batch_size=16, show_progress_bar=True, apply_softmax=False, convert_to_tensor=True)
    pf, pb = soft(fwd.float())[:, ent], soft(bwd.float())[:, ent]
    mutual = torch.minimum(pf, pb)
    print(f"{NLI}: done in {time.time() - t0:.0f}s total", flush=True)

    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        for i, p in enumerate(pairs):
            f.write(json.dumps({"id": p["id"], "crossencoder": {
                "stsb-roberta-large": round(float(sts_scores[i]), 6),
                "nli-deberta-v3-large": round(float(mutual[i]), 6),
                "nli-entail-ab": round(float(pf[i]), 6),
                "nli-entail-ba": round(float(pb[i]), 6),
            }}) + "\n")
    meta = {
        "models": {STS: revision(STS), NLI: revision(NLI)},
        "nliLabels": id2label,
        "serialisation": "tool: <name>\\n<JSON args, no spaces>",
        "device": "cpu",
        "versions": {"python": sys.version.split()[0], "torch": torch.__version__,
                     "transformers": transformers.__version__, "sentence_transformers": sentence_transformers.__version__},
        "pairs": len(pairs),
    }
    with open(META, "w", encoding="utf-8", newline="\n") as f:
        json.dump(meta, f, indent=2)
        f.write("\n")
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
