"""Regression: retired local HTTP image endpoints must not read request bodies."""
import http.client
import importlib.util
from pathlib import Path
import sys
import threading

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tests" / "python"))
import test_worker_bounded  # isolated ML import stubs

spec = importlib.util.spec_from_file_location('retouch_service.server', Path(__file__).with_name('server.py'))
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)

if __name__ == '__main__':
    srv = server.create_server(object(), port=0, secret="synthetic")
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        for path in ('/v1/retouch', '/v1/cull-batch'):
            client = http.client.HTTPConnection(*srv.server_address, timeout=2)
            client.putrequest("POST", path)
            client.putheader("Content-Length", "99999999")
            client.endheaders()
            assert client.getresponse().status == 410
            client.close()
    finally:
        srv.shutdown()
        srv.server_close()
