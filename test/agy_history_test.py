import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from agy_history import History, snapshot

SID = "12345678-1111-2222-3333-123456789abc"
TEXT = "继续 🚀"


class HistoryTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        cwd = patch("agy_history.Path.cwd", return_value=self.root)
        cwd.start()
        self.addCleanup(cwd.stop)
        mock = patch("agy_history.subprocess.run")
        self.run_cli = mock.start()
        self.addCleanup(mock.stop)
        self.ack(SID, TEXT)
        self.history = History(self.root)
        self.db = sqlite3.connect(self.history.path, isolation_level=None)
        self.addCleanup(self.db.close)
        self.db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE search_schema_version(version);
            INSERT INTO search_schema_version VALUES(3);
            CREATE TABLE conversation_parents(conversation_id,parent_id);
            CREATE TABLE conversation_summaries(conversation_id,title,status,not_fully_idle,
                step_count,last_modified_time,app_data_dir,nesting_depth,parent_conversation_id,killed,battle_id);
            CREATE VIRTUAL TABLE conversations_fts USING fts5(conversation_id UNINDEXED,
                chunk_index UNINDEXED,chunk_first_step UNINDEXED,chunk_last_step UNINDEXED,
                last_modified_time UNINDEXED,step_count UNINDEXED,archived UNINDEXED,project,
                user_body,agent_body,user_step_byte_offsets UNINDEXED,agent_step_byte_offsets UNINDEXED);
        """)
        self.db.execute("""INSERT INTO conversation_summaries VALUES
            (?, 'test', 'CASCADE_RUN_STATUS_IDLE', 0, 4, '2026-12-31 09:33:18.451403+00:00',
             'antigravity', 0, '', 0, '')""", (SID,))
        self.db.execute("""INSERT INTO conversations_fts VALUES
            (?,-1,0,0,1798709598451403000,4,0,'Demo','','','','')""", (SID,))
        self.db.execute("""INSERT INTO conversations_fts VALUES
            (?,0,0,3,0,0,0,'',?,?,?,?)""",
            (SID, "嗨🚀\n再来\n", "\n回答\n", b"[[0,0],[2,8]]", b"[[1,0],[3,1]]"))

    def ack(self, sid, text):
        self.run_cli.return_value.stdout = json.dumps({
            "response": {"sendMessage": {"recipientId": sid, "content": text}}
        }).encode()

    def view(self):
        return self.history.request("open", {"sid": SID})

    def send(self, revision, text=TEXT):
        return self.history.request("send", {"sid": SID, "revision": revision, "text": text})

    def test_wal_and_utf8(self):
        self.assertTrue(Path(str(self.history.path) + "-wal").exists())
        with snapshot(self.history.path) as db:
            with self.assertRaises(sqlite3.OperationalError):
                db.execute("DELETE FROM conversation_summaries")
        self.assertEqual(self.history.catalog()["rows"], [
            dict(sessionId=SID, title="test", project="Demo", ts=1798709598, running=False)])
        view = self.view()
        self.assertEqual(view["messages"], [
            dict(role="user", text="嗨🚀"), dict(role="user", text="再来"), dict(role="answer", text="回答")])
        self.assertEqual(self.history.request("read", dict(sid=SID, revision=view["revision"])),
                         {"unchanged": True})
        self.db.close()
        self.assertEqual(self.view(), view)

    def restore(self, table):
        self.db.execute("DELETE FROM " + table)
        self.db.execute("INSERT INTO " + table + " SELECT * FROM original")
        self.db.execute("DROP TABLE original")

    def test_scope(self):
        for update in ["app_data_dir='cli'", "nesting_depth=1", "parent_conversation_id='a'", "killed=1"]:
            with self.subTest(update=update):
                self.db.execute("CREATE TEMP TABLE original AS SELECT * FROM conversation_summaries")
                self.db.execute("UPDATE conversation_summaries SET " + update)
                self.assertEqual(self.history.catalog()["rows"], [])
                with self.assertRaises(ValueError):
                    self.view()
                self.restore("conversation_summaries")
        self.db.execute("UPDATE conversations_fts SET archived=1")
        self.assertEqual(self.history.catalog()["rows"], [])
        with self.assertRaises(ValueError):
            self.view()

    def test_incomplete_index(self):
        for update in ["user_step_byte_offsets='[[0,0],[2,5]]'", "agent_body='cut'",
                       "chunk_last_step=2", "user_step_byte_offsets='[]'", "chunk_index=1",
                       "conversation_id='other'", "agent_step_byte_offsets='[[0,0],[3,1]]'"]:
            with self.subTest(update=update):
                self.db.execute("CREATE TEMP TABLE original AS SELECT * FROM conversations_fts")
                self.db.execute("UPDATE conversations_fts SET " + update + " WHERE chunk_index=0")
                view = self.view()
                self.assertTrue(view["running"])
                self.assertEqual(view["messages"], [])
                self.assertIn("refusal", self.send(view["revision"]))
                self.restore("conversations_fts")
        self.run_cli.assert_not_called()

    def test_recheck(self):
        old = self.view()["revision"]
        self.assertIn("conflict", self.send(str(old)))
        self.assertIn("refusal", self.send(old, "--help"))
        for update in ["not_fully_idle=1", "status='CASCADE_RUN_STATUS_RUNNING'", "step_count=5",
                       "last_modified_time='2026-12-31 09:33:18.451404+00:00'"]:
            self.db.execute("CREATE TEMP TABLE original AS SELECT * FROM conversation_summaries")
            self.db.execute("UPDATE conversation_summaries SET " + update)
            self.assertIn("conflict", self.send(old))
            self.assertIn("refusal", self.send(self.view()["revision"]))
            self.restore("conversation_summaries")
        self.run_cli.assert_not_called()

    def test_explicit_model_is_one_argument_for_this_turn(self):
        params = dict(sid=SID, text=TEXT, revision=self.view()["revision"])
        for bad in ("--unsafe", "a b", "", 3, "x\ny"):
            result = self.history.request("send", dict(params, modelId=bad))
            self.assertEqual(result, {"refusal": "not_sent"})
        self.run_cli.assert_not_called()
        self.history.request("send", dict(params, modelId="gemini-helium-low"))
        self.assertEqual(self.run_cli.call_args.args[0][-4:],
                         ["--as-user", "--model=gemini-helium-low", SID, TEXT])

    def test_live_snapshot_replaces_pending_and_recovers_without_resend(self):
        pool = Mock()
        self.history = History(self.root, pool)
        prior = self.history.view(SID)[0]["messages"]
        steps = dict(zip([0, 2, 3], prior))
        initial = dict(steps=steps, count=4, running=False, phase="", activity=[dict(name="执行命令", state="done")], tools=1,
                       info={"contextUsed": 123, "contextSize": 4000, "model": "Previous", "modelId": "old-high"})
        pool.get.return_value = initial
        self.history.catalog()
        pool.get.assert_not_called()
        first = self.view()
        self.assertTrue(first["live"])
        self.assertEqual(first["info"]["contextSize"], 4000)
        pending = self.history.request("send", dict(sid=SID, text=TEXT, revision=first["revision"], modelId="new-low"))
        self.assertNotIn("model", pending["info"])
        self.assertNotIn("modelId", pending["info"])
        self.assertNotIn("requestedModelId", pending["info"])
        self.assertEqual(pending["activity"], [])
        self.assertEqual(pending["tools"], 0)
        self.assertEqual(first["info"]["model"], "Previous")
        self.assertEqual(pending["messages"][-1], dict(role="user", text=TEXT))
        pool.wait_change.return_value = dict(initial, count=6, running=True, phase="正在回答",
                                             steps={**steps, 4: dict(role="user", text=TEXT),
                                                    5: dict(role="answer", text="前缀")})
        partial = self.history.request("read", dict(sid=SID, revision=pending["revision"]))
        self.assertEqual(len(partial["messages"]), len(prior) + 2)
        self.assertEqual(partial["messages"][-1]["text"], "前缀")
        self.assertTrue(partial["running"])
        self.assertEqual(partial["info"]["requestedModelId"], "new-low")
        self.assertNotIn("requestedModelId", initial["info"])
        pool.get.return_value = None
        fallback = self.history.request("read", dict(sid=SID, revision=partial["revision"]))
        self.assertFalse(fallback["live"])
        self.assertNotIn("info", fallback)
        self.assertTrue(fallback["running"])
        self.assertEqual(fallback["messages"], prior + [dict(role="user", text=TEXT)])
        self.assertIn("conflict", self.send(partial["revision"]))
        updated = dict(pool.wait_change.return_value, running=False, phase="")
        updated["steps"][5] = dict(role="answer", text="定稿")
        pool.get.return_value = updated
        fresh = self.view()
        self.assertEqual(fresh["messages"][-1]["text"], "定稿")
        self.assertTrue(fresh["running"])
        self.assertTrue(self.history.marker(SID).exists())
        self.db.execute("UPDATE conversation_summaries SET step_count=6")
        self.db.execute("UPDATE conversations_fts SET step_count=6 WHERE chunk_index=-1")
        self.assertTrue(self.view()["running"])
        self.db.execute("""INSERT INTO conversations_fts VALUES
            (?,1,4,5,0,0,0,'',?,?,'[[4,0]]','[[5,0]]')""", (SID, TEXT + "\n", "定稿\n"))
        final = self.view()
        self.assertFalse(final["running"])
        self.assertEqual(final["info"]["requestedModelId"], "new-low")
        updated["info"] = dict(model="New", modelId="new-low")
        self.assertNotIn("requestedModelId", self.view()["info"])
        updated["info"] = initial["info"]
        updated["steps"][6] = dict(role="user", text=TEXT)
        updated["count"] = 7
        self.assertNotIn("requestedModelId", self.view()["info"])
        self.assertFalse(self.history.marker(SID).exists())
        self.assertEqual(final["messages"], prior + [dict(role="user", text=TEXT), dict(role="answer", text="定稿")])
        self.run_cli.assert_called_once()

    def test_disconnect_cannot_turn_old_idle_index_into_send_permission(self):
        pool = Mock()
        self.history = History(self.root, pool)
        for count in (4, 5):
            pool.get.return_value = dict(steps={}, count=count, running=True, phase="正在处理",
                                         activity=[], tools=0, info={})
            self.assertTrue(self.view()["running"])
            pool.get.return_value = None
            self.history.catalog()
            old = self.view()
            self.assertFalse(old["live"])
            self.assertEqual(self.send(old["revision"]), {"refusal": "stream_unavailable"})
        self.run_cli.assert_not_called()

    def test_live_requires_membership_and_fresh_steps(self):
        pool = Mock()
        self.history = History(self.root, pool)
        pool.get.return_value = dict(count=2)
        self.assertFalse(self.view()["live"])
        pool.get.reset_mock()
        self.db.execute("UPDATE conversations_fts SET archived=1")
        with self.assertRaises(ValueError):
            self.view()
        pool.get.assert_not_called()
        pool.drop.assert_called_once_with(SID)
        self.run_cli.assert_not_called()

    def test_ack_pending_across_restart(self):
        old = self.view()["revision"]
        view = self.send(old)
        self.assertTrue(view["running"])
        self.assertFalse(view.get("unconfirmed"))
        self.assertEqual(view["messages"][-1], dict(role="user", text=TEXT))
        self.assertNotEqual(view["revision"], old)
        self.assertEqual(self.run_cli.call_args.args[0],
                         [str(self.root / "bin/agentapi"), "send-message", "--as-user", SID, TEXT])
        self.history = History(self.root)
        self.assertIn("conflict", self.send(old))
        # Restart discards the transient echo, but retains the durable send guard.
        self.assertIn("conflict", self.send(view["revision"]))
        self.assertEqual(self.send(self.view()["revision"]), {"refusal": "session_busy"})
        self.db.execute("UPDATE conversation_summaries SET step_count=6")
        self.db.execute("UPDATE conversations_fts SET step_count=6 WHERE chunk_index=-1")
        self.db.execute("""INSERT INTO conversations_fts VALUES
            (?,1,4,5,0,0,0,'',?,?,'[[4,0]]','[[5,0]]')""", (SID, "other\n", "好\n"))
        self.assertTrue(self.view()["running"])
        self.db.execute("UPDATE conversations_fts SET user_body=? WHERE chunk_index=1", ("  " + TEXT + "  \n",))
        self.assertFalse(self.history.catalog()["rows"][0]["running"])
        self.assertFalse(self.view()["running"])
        self.run_cli.assert_called_once()

    def test_corrupt_marker_only_blocks_its_own_conversation(self):
        other = "f" + SID[1:]
        for table in ["conversation_summaries", "conversations_fts"]:
            self.db.execute("CREATE TEMP TABLE original AS SELECT * FROM " + table)
            self.db.execute("UPDATE original SET conversation_id=?", (other,))
            self.db.execute("INSERT INTO " + table + " SELECT * FROM original")
            self.db.execute("DROP TABLE original")
        for raw in (b"", b"\xff", b"4\npartial\naccepted\n", b"9" * 5000):
            with self.subTest(length=len(raw)):
                marker = self.history.marker(SID)
                marker.write_bytes(raw)
                self.history = History(self.root)
                rows = self.history.catalog()["rows"]
                self.assertEqual({r["sessionId"]: r["running"] for r in rows}, {SID: True, other: False})
                view = self.view()
                self.assertTrue(view["unconfirmed"])
                self.assertEqual(self.send(view["revision"]), {"refusal": "session_busy"})
                self.assertEqual(marker.read_bytes(), raw)
        self.run_cli.assert_not_called()

    def test_failed_launch_releases_reservation(self):
        revision = self.view()["revision"]
        for error in [FileNotFoundError(), PermissionError(), NotADirectoryError()]:
            self.run_cli.side_effect = error
            self.assertEqual(self.send(revision), {"refusal": "not_sent"})
            self.history = History(self.root)
            self.assertFalse(self.history.marker(SID).exists())
            self.assertFalse(self.view()["running"])
        self.run_cli.side_effect = None
        self.assertTrue(self.send(revision)["running"])

    def test_uncertain_result(self):
        for result in ["wrong-id", "wrong-content", "timeout", "io-error", "nonzero-exit"]:
            with self.subTest(result=result):
                self.ack("other" if result == "wrong-id" else SID, "other" if result == "wrong-content" else TEXT)
                if result == "timeout":
                    self.run_cli.side_effect = subprocess.TimeoutExpired([], 18)
                elif result == "io-error":
                    self.run_cli.side_effect = OSError()
                elif result == "nonzero-exit":
                    self.run_cli.side_effect = subprocess.CalledProcessError(1, [])
                view = self.send(self.view()["revision"])
                self.assertTrue(view["unconfirmed"])
                self.history = History(self.root)
                self.assertIn("refusal", self.send(self.view()["revision"]))
                self.run_cli.assert_called_once()
                self.run_cli.reset_mock()
                self.history.marker(SID).unlink()


if __name__ == "__main__":
    unittest.main()
