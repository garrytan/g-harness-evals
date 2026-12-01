import pytest

from celery import states
from t.unit.backends.test_redis import ConnectionError, redis


class FinishedResult:
    """A single result that resolves itself while it is polled, as AsyncResult does."""

    def __init__(self, meta):
        self.meta = meta
        self.id = meta['task_id']

    def _iter_meta(self, **kwargs):
        return iter([self.meta])


class ConsumerCase:
    def get_consumer(self):
        from celery.backends.redis import RedisBackend

        class _RedisBackend(RedisBackend):
            pass

        _RedisBackend.redis = redis
        consumer = _RedisBackend(app=self.app).result_consumer
        consumer._connection_errors = (ConnectionError,)
        return consumer


class test_revoked_stays_buffered(ConsumerCase):

    def test_polled_revoked_meta_stays_in_the_buffer(self):
        consumer = self.get_consumer()
        consumer.start('revoked-1')
        meta = {'task_id': 'revoked-1', 'status': states.REVOKED, 'result': None}
        consumer.on_wait_for_pending(FinishedResult(meta))
        assert consumer._pending_messages.total == 1
        assert consumer._pending_messages.take('revoked-1') == meta
