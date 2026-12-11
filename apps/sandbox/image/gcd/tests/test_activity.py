"""The activity stamp (activity.py)."""
import os

from gcd import activity


def test_nothing_stamped_reads_as_none(machine):
    assert activity.last() is None


def test_touch_writes_the_epoch_second(machine):
    assert activity.touch(now=1_700_000_000.9) is True
    assert activity.last() == 1_700_000_000
    with open(machine / "activity") as f:
        assert f.read() == "1700000000\n"


def test_at_most_one_write_per_second(machine):
    assert activity.touch(now=100.0) is True
    os.unlink(machine / "activity")
    assert activity.touch(now=100.5) is False      # same second: no write at all
    assert activity.last() is None
    assert activity.touch(now=101.0) is True
    assert activity.last() == 101


def test_clock_set_back_is_followed(machine):
    """After a restore the clock can be anywhere; the newest reading wins."""
    activity.touch(now=5_000.0)
    assert activity.touch(now=4_000.0) is True
    assert activity.last() == 4_000


def test_leaves_no_temporary_file(machine):
    activity.touch(now=7.0)
    assert os.listdir(machine) == ["activity"]


def test_creates_a_missing_state_dir(machine, monkeypatch):
    monkeypatch.setenv("GC_STATE_DIR", str(machine / "not" / "yet"))
    assert activity.touch(now=9.0) is True
    assert activity.last() == 9


def test_never_raises_when_it_cannot_write(machine, monkeypatch):
    blocker = machine / "file"
    blocker.write_text("")
    monkeypatch.setenv("GC_STATE_DIR", str(blocker / "below-a-file"))
    assert activity.touch(now=11.0) is False
    assert activity.last() is None


def test_garbage_reads_as_none(machine):
    (machine / "activity").write_text("soon\n")
    assert activity.last() is None
