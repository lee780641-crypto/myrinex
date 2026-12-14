"""Offline deployment contract tests. No models, network, CUDA or third-party packages required."""
import json, tempfile, hashlib, unittest
from pathlib import Path
from unittest.mock import patch
import install, plan

class Release(unittest.TestCase):
    def test_profiles(self):
        self.assertEqual(len(plan.MODELS),27)
        self.assertEqual(len(plan.selection(plan.PROFILES)),len(plan.MODELS))
        for m in plan.MODELS:
            self.assertRegex(m["sha256"],"^[0-9a-f]{64}$")
            self.assertRegex(m["revision"],"^[0-9a-f]{40}$")
            self.assertTrue(plan.url(m).startswith("https://huggingface.co/"))
        self.assertEqual(sum(m["bytes"] for m in plan.selection(["image","video"])),64177855273)

    def test_options(self):
        hw=dict(os="Windows",arch="AMD64",cards=[dict(vram_mib=24576)],
                ram_gib=128,volume_free_gb=1000,driver_cuda="13.5")
        self.assertIn("fast_video",str(plan.options(hw)))
        self.assertNotIn("fast_video",str(plan.options(dict(hw,driver_cuda="12.6"))))
        for delta in (dict(cards=[]),dict(volume_free_gb=4),dict(os="Darwin"),dict(driver_cuda=None)):
            self.assertEqual(plan.options(dict(hw,**delta)),["preview"])

    def test_guide(self):
        obj=plan.guide()
        self.assertIn("模型与设备",obj["steps"][4]["body"])
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)/"invalid.json"
            obj["steps"].pop(3)
            path.write_text(json.dumps(obj),"utf8")
            with self.assertRaises(ValueError):
                plan.guide(path)

    def test_single_assistant_guide(self):
        stages={s["id"]:s for s in plan.guide()["steps"]}
        self.assertIn("社区", stages["choose"]["body"])
        self.assertIn("模型", stages["extend"]["question"])
        for fragment in ("每秒","VPN","继续验收"):
            self.assertIn(fragment,stages["install"]["body"])

    def test_hash_and_resume(self):
        with tempfile.TemporaryDirectory() as d, patch.object(install,"ROOT",Path(d).resolve()), patch.object(install.subprocess,"run") as curl:
            path=install.ROOT/"test.safetensors"
            partial=path.with_suffix(".safetensors.part")
            partial.write_bytes(b"test")
            sha=hashlib.sha256(b"test").hexdigest()
            for _ in range(2):
                install.fetch("https://example.invalid/",path,sha,4)
            curl.assert_not_called()
            self.assertEqual(path.read_bytes(),b"test")
            with self.assertRaises(ValueError):
                install.fetch("https://example.invalid/",path,"0"*64,4)
            self.assertEqual(path.read_bytes(),b"test")

if __name__=="__main__":
    unittest.main()
