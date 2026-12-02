import hashlib

from itsdangerous.signer import HMACAlgorithm
from itsdangerous.signer import Signer


def test_default_digest_is_lazy():
    assert Signer.default_digest_method is not hashlib.sha1
    assert HMACAlgorithm.default_digest_method is not hashlib.sha1
    assert Signer("secret").sign(b"value")
