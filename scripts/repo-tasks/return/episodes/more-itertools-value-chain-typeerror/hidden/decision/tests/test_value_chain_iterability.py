from unittest import TestCase

import more_itertools as mi


class OldStyleSequence:
    def __getitem__(self, index):
        if index < 3:
            return index * 10
        raise IndexError(index)


class ValueChainIterabilityTests(TestCase):
    def test_getitem_sequence_is_flattened(self):
        self.assertEqual(list(mi.value_chain(1, OldStyleSequence(), 2)), [1, 0, 10, 20, 2])
