from __future__ import annotations

from unittest.mock import Mock, patch

import pytest

import t.skip
from kombu.asynchronous import http
from kombu.asynchronous.http.curl import CurlClient

pytest.importorskip('pycurl')


@pytest.fixture
def curl_client(hub):
    patcher = patch('kombu.asynchronous.http.curl.pycurl')
    patcher.start().CurlMulti.side_effect = lambda: Mock(name='CurlMulti')

    class Client(CurlClient):
        Curl = Mock(name='Curl')

    def make():
        x = Client(hub)
        x._timeout_check_tref = Mock(name='timeout_check_tref')
        return x

    yield make
    patcher.stop()


def request():
    return http.Request('http://localhost:9/queue')


@t.skip.if_pypy
class test_hub_reset_client:

    def test_client_after_reset_still_sends(self, hub, curl_client):
        with patch.object(http, 'Client', lambda hub=None, **kwargs: curl_client()):
            http.get_client(hub)
            hub.reset()
            y = http.get_client(hub)
        started = y._multi.add_handle.call_count
        y.add_request(request())
        assert y._multi.add_handle.call_count == started + 1
        hub.close()
        y._multi.close.assert_called_once_with()

    def test_subclass_close_without_arguments_survives_hub_close(self, hub):
        closed = []

        class Client(http.BaseClient):
            def add_request(self, request):
                return request

            def close(self):
                closed.append(self)

        c = Client(hub)
        hub.close()
        assert c in closed

    def test_subclass_close_without_arguments_survives_reset(self, hub):
        closed = []

        class Client(http.BaseClient):
            def add_request(self, request):
                return request

            def close(self):
                closed.append(self)

        c = Client(hub)
        hub._current_http_client = c
        hub.reset()
        hub.close()
        assert c in closed
