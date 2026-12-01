import unittest

from cachetools import RRCache


class RREmptyMessageTest(unittest.TestCase):
    def test_empty_message(self):
        class MyCache(RRCache):
            pass

        for cls in (RRCache, MyCache):
            cache = cls(maxsize=2, choice=min)
            with self.assertRaises(KeyError) as ctx:
                cache.popitem()
            message = ctx.exception.args[0] if ctx.exception.args else ""
            self.assertEqual("popitem(): cache is empty", message)
