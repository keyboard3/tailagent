from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from agy_projection import Projection


def step(kind, status="DONE", **fields):
    return dict(type="CORTEX_STEP_TYPE_" + kind, status="CORTEX_STEP_STATUS_" + status, **fields)


def answer(text, status="GENERATING"):
    return step("PLANNER_RESPONSE", status, plannerResponse={
        "response": text, "modifiedResponse": text, "thinking": "secret",
    }, metadata={"modelUsage": {"model": "MODEL_PLACEHOLDER_secret"}})


def delta(length, indices, rows, **fields):
    return dict(mainTrajectoryUpdate={"stepsUpdate": {
        "totalLength": length, "indices": indices, "steps": rows,
    }}, **fields)


USER = step("USER_INPUT", userInput={"userResponse": "你好", "items": [{"text": "secret"}]})
TOOL = step("RUN_COMMAND", "RUNNING", runCommand={"command": "secret", "result": "secret"})


def initial(*rows):
    return delta(len(rows), list(range(len(rows))), list(rows),
                 conversationId="chat", trajectoryId="main", fullyIdle=True)


class ProjectionTest(unittest.TestCase):
    def setUp(self):
        self.p = Projection("chat")

    def test_stream_revisions_and_reconnect(self):
        self.p.apply(initial(USER))
        for text in ("A", "ABC", "ABC", "短"):
            self.p.apply(delta(2, [1], [answer(text)]))
            view = self.p.snapshot()
            self.assertEqual(view["steps"][1], {"role": "answer", "text": text})
            self.assertEqual(view["phase"], "正在回答")
        done = answer("定稿", "DONE")
        done["plannerResponse"]["modifiedResponse"] = "prior"
        self.p.apply(delta(2, [1], [done]))
        self.p.apply({"status": "CASCADE_RUN_STATUS_IDLE"})
        reconnect = Projection("chat")
        reconnect.apply(initial(USER, done))
        self.assertEqual(self.p.snapshot(), reconnect.snapshot())
        self.assertEqual(self.p.snapshot()["steps"][1]["text"], "定稿")
        self.assertFalse(self.p.snapshot()["running"])
        self.p.apply(delta(1, [], []))
        self.assertEqual(list(self.p.snapshot()["steps"]), [0])

    def test_first_frame_requires_identity_and_coverage(self):
        for field in ("conversationId", "trajectoryId", "mainTrajectoryUpdate"):
            frame = initial(USER)
            del frame[field]
            with self.assertRaises(ValueError):
                self.p.apply(frame)
        with self.assertRaises(ValueError):
            self.p.apply(delta(3, [2], [USER], conversationId="chat", trajectoryId="main"))
        self.p.apply(initial())
        self.assertEqual(self.p.snapshot()["count"], 0)

    def test_conflicting_idle_flag_does_not_override_running_status(self):
        self.p.apply(initial(USER))
        self.p.apply(dict(status="CASCADE_RUN_STATUS_RUNNING", fullyIdle=True))
        self.assertTrue(self.p.snapshot()["running"])
        self.p.apply(dict(fullyIdle=True))
        self.assertTrue(self.p.snapshot()["running"])
        self.p.apply(dict(fullyIdle=False))
        self.p.apply(dict(status="CASCADE_RUN_STATUS_IDLE"))
        self.assertTrue(self.p.snapshot()["running"])
        self.p.apply(dict(fullyIdle=True))
        self.assertFalse(self.p.snapshot()["running"])

    def test_length_can_be_omitted_only_for_existing_positions(self):
        frame = initial(USER)
        del frame["mainTrajectoryUpdate"]["stepsUpdate"]["totalLength"]
        with self.assertRaises(ValueError):
            self.p.apply(frame)
        self.p.apply(initial(USER, answer("初稿")))
        batch = {"indices": [1], "steps": [answer("修订")]}
        self.p.apply({"mainTrajectoryUpdate": {"stepsUpdate": batch}})
        self.assertEqual(self.p.snapshot()["steps"][1]["text"], "修订")
        batch["indices"] = [2]
        with self.assertRaises(ValueError):
            self.p.apply({"mainTrajectoryUpdate": {"stepsUpdate": batch}})

    def test_rejected_updates_are_atomic(self):
        self.p.apply(initial(USER))
        before = self.p.snapshot()
        for frame in (
            {"conversationId": "other"}, {"trajectoryId": "other"}, {"fullyIdle": 1},
            delta(2, [1, 0], [TOOL, None]), delta(2, [1], []), delta(1, [0, 0], [USER, USER]),
            delta(1, [-1], [USER]), delta(2, [True], [USER]), delta(1, [1], [USER]),
            delta(10**12, [2], [USER]), delta(1, [0], [answer({"secret": 1})]),
            delta(2, [1], [TOOL], fullyIdle="true"), delta(False, [], []),
        ):
            with self.assertRaises(ValueError):
                self.p.apply(frame)
            self.assertEqual(before, self.p.snapshot())

    def test_only_public_fields_and_current_turn_activity(self):
        frame = initial(USER, TOOL, USER, step("UNKNOWN", text="secret"), answer("正文"))
        self.p.apply(frame)
        self.p.apply(delta(6, [5], [TOOL], fullyIdle=False))
        view = self.p.snapshot()
        self.assertEqual(view["steps"][0], {"role": "user", "text": "你好"})
        self.assertEqual(view["activity"], [{"name": "执行命令", "state": "running"}])
        self.assertEqual(view["tools"], 1)
        self.assertEqual(view["phase"], "正在使用工具")
        self.assertNotIn("secret", repr(view))
        self.assertNotIn("secret", repr(vars(self.p)))
        view["activity"][0].clear()
        view["steps"][0].clear()
        self.assertIn("text", self.p.snapshot()["steps"][0])
        self.assertIn("state", self.p.snapshot()["activity"][0])
        for status, expected in (("DONE", "done"), ("FAILED", "failed")):
            self.p.apply(delta(6, [5], [step("RUN_COMMAND", status)]))
            self.assertEqual(self.p.snapshot()["activity"][0]["state"], expected)

    def test_generic_step_is_replaced_by_command_at_same_position(self):
        self.p.apply(initial(USER, answer("")))
        for status, expected in (("PENDING", []), ("RUNNING", [dict(name="调用工具", state="running")])):
            self.p.apply(delta(3, [2], [step("GENERIC", status, generic={"input": "secret"})], fullyIdle=False))
            self.assertEqual(self.p.snapshot()["activity"], expected)
            self.assertNotIn("secret", repr(vars(self.p)))
        self.assertEqual(self.p.snapshot()["phase"], "正在使用工具")
        self.p.apply(delta(3, [2], [step("RUN_COMMAND")]))
        self.assertEqual(self.p.snapshot()["activity"], [dict(name="执行命令", state="done")])
        self.assertEqual(self.p.snapshot()["tools"], 1)

    def test_last_planner_model_does_not_cross_turns_or_trust_conflicts(self):
        code = "MODEL_PLACEHOLDER_M527"
        row = answer("测试")
        row["metadata"] = dict(generatorModel=code, modelUsage=dict(model=code))
        self.p.apply(initial(USER, row, TOOL))
        self.assertEqual(self.p.generator(), code)
        self.assertNotIn(code, repr(self.p.snapshot()))
        self.p.apply(delta(4, [3], [USER]))
        self.assertIsNone(self.p.generator())
        row["metadata"]["generatorModel"] = "MODEL_PLACEHOLDER_M558"
        self.p.apply(delta(5, [4], [row]))
        self.assertIsNone(self.p.generator())
        del row["metadata"]["generatorModel"]
        self.p.apply(delta(5, [4], [row]))
        self.assertEqual(self.p.generator(), code)
        self.p.apply(delta(4, [], []))
        self.assertIsNone(self.p.generator())

    def test_context_usage_is_validated_and_independent(self):
        self.p.apply(initial(USER))
        for used, size in ((0, 10), ("3", "10")):
            self.p.apply({"contextWindowUsage": {"estimatedTokensUsed": used, "maxContextTokens": size}})
            self.p.snapshot()["info"].clear()
            self.assertEqual(self.p.snapshot()["info"], {"contextUsed": int(used), "contextSize": 10})
        for used, size in ((True, 10), (-1, 10), (11, 10), (0, 0), (None, 1), (1, 2**54)):
            self.p.apply({"contextWindowUsage": {"estimatedTokensUsed": used, "maxContextTokens": size}})
            self.assertEqual(self.p.snapshot()["info"], {})


if __name__ == "__main__":
    unittest.main()
