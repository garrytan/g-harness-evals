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


import logging


def dropped_records(hub, curl_client, caplog):
    x = curl_client()
    x.close()
    names = [n for n in list(logging.root.manager.loggerDict) if n == 'kombu' or n.startswith('kombu.')]
    saved = []
    for n in names:
        lg = logging.getLogger(n)
        saved.append((lg, lg.level, lg.disabled, lg.propagate))
        lg.setLevel(logging.DEBUG)
        lg.disabled = False
        lg.propagate = True
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    try:
        x.add_request(request())
    finally:
        for lg, level, disabled, propagate in saved:
            lg.setLevel(level)
            lg.disabled = disabled
            lg.propagate = propagate
    return [r.levelno for r in caplog.records]


@t.skip.if_pypy
def test_dropped_request_logged_at_debug(hub, curl_client, caplog):
    levels = dropped_records(hub, curl_client, caplog)
    assert logging.DEBUG in levels and not any(level >= logging.WARNING for level in levels)
