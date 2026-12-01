from collections import deque
from unittest.mock import Mock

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


class TrackedResult(FinishedResult):
    """A result the backend is still tracking when its finished meta is polled."""

    def __init__(self, meta):
        super().__init__(meta)
        self.cached = []

    def _maybe_set_cache(self, meta):
        self.cached.append(meta)


class test_polled_ready_meta_takes_the_normal_path(ConsumerCase):

    @pytest.mark.parametrize('status', [states.SUCCESS, states.FAILURE])
    def test_on_message_callback_sees_finished_meta(self, status):
        consumer = self.get_consumer()
        consumer.start('cb-1')
        consumer.on_message = Mock(name='on_message')
        meta = {'task_id': 'cb-1', 'status': status, 'result': 3}
        consumer.on_wait_for_pending(FinishedResult(meta))
        consumer.on_message.assert_called_once_with(meta)

    def test_tracked_result_is_cached_and_delivered(self):
        consumer = self.get_consumer()
        consumer.start('tracked-1')
        meta = {'task_id': 'tracked-1', 'status': states.SUCCESS, 'result': 5}
        result = TrackedResult(meta)
        consumer._pending_results[0][result.id] = result
        bucket = deque()
        consumer.buckets[result] = bucket
        consumer.on_wait_for_pending(result)
        assert result.cached == [meta]
        assert list(bucket) == [result]
        assert result not in consumer.buckets
