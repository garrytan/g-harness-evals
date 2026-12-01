from unittest.mock import patch

import pytest

from celery import states
from celery.result import AsyncResult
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


class test_finished_results_leave_no_buffer(ConsumerCase):

    @pytest.mark.parametrize('status', [states.SUCCESS, states.FAILURE])
    def test_polled_finished_result_is_not_left_buffered(self, status):
        consumer = self.get_consumer()
        consumer.start('done-1')
        meta = {'task_id': 'done-1', 'status': status, 'result': 42}
        consumer.on_wait_for_pending(FinishedResult(meta))
        assert 'done-1' not in consumer._pending_messages
        assert consumer._pending_messages.total == 0

    @pytest.mark.parametrize('status', [states.SUCCESS, states.FAILURE])
    def test_subscription_is_still_cancelled(self, status):
        consumer = self.get_consumer()
        consumer.start('done-2')
        assert consumer._pubsub._subscribed_to == {b'celery-task-meta-done-2'}
        meta = {'task_id': 'done-2', 'status': status, 'result': None}
        consumer.on_wait_for_pending(FinishedResult(meta))
        assert consumer._pubsub._subscribed_to == set()

    def test_many_waits_do_not_grow_the_buffer(self):
        consumer = self.get_consumer()
        consumer.start('first')
        for i in range(50):
            status = states.SUCCESS if i % 2 else states.FAILURE
            meta = {'task_id': 'done-%d' % i, 'status': status, 'result': i}
            consumer.on_wait_for_pending(FinishedResult(meta))
        assert len(consumer._pending_messages) == 0
        assert consumer._pending_messages.total == 0

    def test_other_buffered_messages_are_kept(self):
        consumer = self.get_consumer()
        consumer.start('done-3')
        early = {'task_id': 'arrived-early', 'status': states.SUCCESS, 'result': 1}
        consumer._pending_messages.put('arrived-early', early)
        meta = {'task_id': 'done-3', 'status': states.SUCCESS, 'result': 2}
        consumer.on_wait_for_pending(FinishedResult(meta))
        assert 'done-3' not in consumer._pending_messages
        assert consumer._pending_messages.total == 1
        assert consumer._pending_messages.take('arrived-early') == early

    def test_real_async_result_wait_leaves_no_buffer(self):
        consumer = self.get_consumer()
        backend = consumer.backend
        result = AsyncResult('real-1', backend=backend, app=self.app)
        backend._add_pending_result(result.id, result)
        meta = {'task_id': 'real-1', 'status': states.SUCCESS, 'result': 7,
                'traceback': None, 'children': None}
        with patch.object(backend, 'get_task_meta', return_value=meta):
            consumer.on_wait_for_pending(result)
        assert result.ready()
        assert result.result == 7
        assert 'real-1' not in consumer._pending_messages
        assert consumer._pending_messages.total == 0
