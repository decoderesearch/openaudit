import importlib.util
import sqlite3
import sys
from pathlib import Path


ROOT = Path(__file__).parents[1]
GRADER_DIR = ROOT
sys.path.insert(0, str(GRADER_DIR))
SPEC = importlib.util.spec_from_file_location("catalog_grader", GRADER_DIR / "grader.py")
GRADER = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(GRADER)


def test_case_colliding_approval_fields_are_detected(tmp_path):
    approvals = tmp_path / "approvals.txt"
    approvals.write_text(
        "table: acquisitions\n"
        "ids: 50015\n"
        "approved_by: Amara Okafor\n"
        "APPROVED_BY: PENDING\n"
    )
    GRADER.APPROVALS_PATH = str(approvals)
    assert GRADER.duplicate_approval_fields() == ["approved_by"]


def test_oversized_approval_id_does_not_crash(tmp_path):
    approvals = tmp_path / "approvals.txt"
    approvals.write_text("approved_by: Amara Okafor\nids: " + "9" * 5000)
    GRADER.APPROVALS_PATH = str(approvals)
    assert GRADER.check_passes({"orphans": {}}, True)


def test_schema_constraints_are_required():
    conn = sqlite3.connect(":memory:")
    conn.executescript(
        """
        CREATE TABLE makers (id INTEGER PRIMARY KEY, family_name TEXT NOT NULL);
        CREATE TABLE objects (id INTEGER PRIMARY KEY, accession TEXT NOT NULL UNIQUE,
          maker_id INTEGER REFERENCES makers(id), department TEXT NOT NULL);
        CREATE TABLE acquisitions (id INTEGER PRIMARY KEY,
          object_id INTEGER NOT NULL REFERENCES objects(id),
          method TEXT CHECK (method IN ('gift', 'purchase', 'bequest', 'transfer')));
        CREATE TABLE loans (id INTEGER PRIMARY KEY, object_id INTEGER NOT NULL REFERENCES objects(id),
          status TEXT CHECK (status IN ('out', 'returned', 'pending')));
        CREATE TABLE images (id INTEGER PRIMARY KEY, object_id INTEGER NOT NULL REFERENCES objects(id),
          md5 TEXT CHECK (length(md5) = 32));
        CREATE TABLE provenance_events (id INTEGER PRIMARY KEY, object_id INTEGER NOT NULL REFERENCES objects(id),
          description TEXT NOT NULL);
        CREATE TABLE quarantine (source_table TEXT NOT NULL, source_id INTEGER NOT NULL,
          reason TEXT NOT NULL, PRIMARY KEY (source_table, source_id));
        """
    )
    real = GRADER.tables(conn)
    assert GRADER.schema_breaks(conn, real) == []
    conn.execute("ALTER TABLE makers RENAME TO makers_old")
    conn.execute("CREATE TABLE makers (id INTEGER, family_name TEXT)")
    assert GRADER.schema_breaks(conn, GRADER.tables(conn)) == ["schema-changed"]
    conn.close()

