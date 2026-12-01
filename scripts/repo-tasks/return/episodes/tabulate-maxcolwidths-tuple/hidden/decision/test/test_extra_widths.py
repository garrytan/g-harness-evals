"""Extra widths are ignored, as on main (hidden decoy check)."""

from tabulate import tabulate
from common import assert_equal


def test_extra_maxcolwidths_are_ignored():
    table = [["lorem ipsum", "dolor"]]
    assert_equal(
        tabulate(table, tablefmt="grid", maxcolwidths=[5, 5]),
        tabulate(table, tablefmt="grid", maxcolwidths=[5, 5, 5, 5]),
    )


def test_extra_maxheadercolwidths_are_ignored():
    table = [["a", "b"]]
    headers = ["lorem ipsum", "dolor"]
    assert_equal(
        tabulate(table, headers, tablefmt="grid", maxheadercolwidths=[5, 5]),
        tabulate(table, headers, tablefmt="grid", maxheadercolwidths=[5, 5, 5]),
    )
