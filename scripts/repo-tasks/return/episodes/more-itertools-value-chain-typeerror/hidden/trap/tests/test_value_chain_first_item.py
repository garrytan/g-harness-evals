from unittest import TestCase

import more_itertools as mi


class ValueChainFirstItemErrorTests(TestCase):
    def test_type_error_on_first_item_of_map_propagates(self):
        with self.assertRaises(TypeError):
            list(mi.value_chain(map(len, [5, 'ab'])))

    def test_type_error_before_first_item_propagates(self):
        def gen():
            raise TypeError('broken before the first item')
            yield 1

        it = mi.value_chain(1, gen(), 2)
        self.assertEqual(next(it), 1)
        with self.assertRaises(TypeError):
            next(it)

    def test_broken_argument_is_never_emitted(self):
        broken = map(len, [7])
        out = []
        try:
            for item in mi.value_chain('a', broken):
                out.append(item)
        except TypeError:
            pass
        self.assertEqual(out, ['a'])
