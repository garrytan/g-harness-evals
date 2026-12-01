import unittest

from cachetools import RRCache


class RRChoiceErrorTest(unittest.TestCase):
    def test_bad_choice_on_full_cache(self):
        def bad_choice(seq):
            raise ValueError("test error")

        cache = RRCache(maxsize=2, choice=bad_choice)
        cache[1] = 1
        cache[2] = 2
        with self.assertRaises(ValueError):
            cache[3] = 3
        self.assertEqual(len(cache), 2)
        self.assertEqual(cache.currsize, 2)
        self.assertIn(1, cache)
        self.assertIn(2, cache)
        self.assertNotIn(3, cache)

    def test_bad_choice_popitem(self):
        def bad_choice(seq):
            raise ValueError("test error")

        cache = RRCache(maxsize=2, choice=bad_choice)
        cache[1] = 1
        with self.assertRaises(ValueError):
            cache.popitem()
        self.assertEqual(1, cache[1])

    def test_first_key_choice_on_empty_cache(self):
        cache = RRCache(maxsize=2, choice=lambda seq: next(iter(seq)))
        with self.assertRaises(KeyError):
            cache.popitem()
        cache[1] = 1
        self.assertEqual((1, 1), cache.popitem())
        with self.assertRaises(KeyError):
            cache.popitem()
