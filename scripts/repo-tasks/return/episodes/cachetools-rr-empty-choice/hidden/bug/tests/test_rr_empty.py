import random
import unittest

from cachetools import RRCache


class RREmptyChoiceTest(unittest.TestCase):
    def _check(self, choice):
        cache = RRCache(maxsize=2, choice=choice)

        with self.assertRaises(KeyError):
            cache.popitem()

        cache[1] = 1
        self.assertEqual((1, 1), cache.popitem())

        with self.assertRaises(KeyError):
            cache.popitem()

    def test_min(self):
        self._check(min)

    def test_max(self):
        self._check(max)

    def test_sorted_first(self):
        self._check(lambda seq: sorted(seq)[0])

    def test_default_choice(self):
        self._check(random.choice)

    def test_seeded_random_choice(self):
        self._check(random.Random(42).choice)

    def test_eviction_with_custom_choice(self):
        cache = RRCache(maxsize=2, choice=max)
        cache[1] = 1
        cache[2] = 2
        cache[3] = 3
        self.assertEqual(2, len(cache))
        self.assertNotIn(2, cache)
        self.assertEqual({1: 1, 3: 3}, dict(cache))

    def test_pop_until_empty(self):
        cache = RRCache(maxsize=3, choice=min)
        cache.update({1: 1, 2: 2, 3: 3})
        self.assertEqual([(1, 1), (2, 2), (3, 3)], [cache.popitem() for _ in range(3)])
        with self.assertRaises(KeyError):
            cache.popitem()
        self.assertEqual(0, len(cache))
        self.assertEqual(0, cache.currsize)

    def test_clear_then_popitem(self):
        cache = RRCache(maxsize=2, choice=min)
        cache[1] = 1
        cache.clear()
        with self.assertRaises(KeyError):
            cache.popitem()
