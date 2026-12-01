from unittest import TestCase

import more_itertools as mi


class ValueChainErrorTests(TestCase):
    def test_type_error_while_iterating_propagates(self):
        def gen():
            yield 1
            yield 2
            raise TypeError('failure inside the iterable')

        it = mi.value_chain(gen(), 3)
        self.assertEqual([next(it), next(it)], [1, 2])
        with self.assertRaises(TypeError):
            next(it)

    def test_type_error_from_lazy_map_propagates(self):
        it = mi.value_chain(map(len, ['ab', 'cde', 5]))
        self.assertEqual([next(it), next(it)], [2, 3])
        with self.assertRaises(TypeError):
            next(it)

    def test_object_that_cannot_be_iterated_is_emitted(self):
        class NotIterable:
            def __iter__(self):
                raise TypeError('not iterable')

        obj = NotIterable()
        self.assertEqual(list(mi.value_chain(1, obj, [2, 3])), [1, obj, 2, 3])

    def test_scalars_and_strings_are_emitted(self):
        obj = object()
        actual = list(mi.value_chain(1, None, 2.5, 'ab', b'cd', obj, [3, 4]))
        self.assertEqual(actual, [1, None, 2.5, 'ab', b'cd', obj, 3, 4])

    def test_arguments_are_consumed_lazily(self):
        seen = []

        def gen():
            for i in range(3):
                seen.append(i)
                yield i

        it = mi.value_chain(gen(), 'x')
        self.assertEqual(next(it), 0)
        self.assertEqual(seen, [0])
        self.assertEqual(list(it), [1, 2, 'x'])
