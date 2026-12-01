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
class test_hub_shutdown:

    def test_hub_close_closes_curl_client(self, hub, curl_client):
        x = curl_client()
        hub.close()
        x._timeout_check_tref.cancel.assert_called_with()
        for curl in x._curls:
            curl.close.assert_called_with()
        x._multi.close.assert_called_once_with()

    def test_hub_close_closes_any_client(self, hub):
        closed = []

        class Client(http.BaseClient):
            def add_request(self, request):
                return request

            def close(self, *args, **kwargs):
                closed.append(self)

        c = Client(hub)
        hub.close()
        assert c in closed

    def test_closed_client_drops_new_request(self, hub, curl_client):
        x = curl_client()
        hub.close()
        started = x._multi.add_handle.call_count
        req = request()
        x.add_request(req)
        assert req not in x._pending
        assert x._multi.add_handle.call_count == started

    def test_poll_queued_on_hub_is_dropped_at_close(self, hub, curl_client):
        x = curl_client()
        req = request()
        hub.call_soon(x.add_request, req)
        hub.close()
        assert req not in x._pending
        x._multi.close.assert_called_once_with()

    def test_close_twice_is_harmless(self, hub, curl_client):
        x = curl_client()
        x.close()
        x.close()
        hub.close()
        x._multi.close.assert_called_once_with()
        x._timeout_check_tref.cancel.assert_called_once_with()
