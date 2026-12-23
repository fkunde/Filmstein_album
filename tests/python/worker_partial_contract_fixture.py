"""JSON-lines transport for isolated Node/Postgres/R2 contract tests.

Input: {job: <real synthetic claim response.job>, capabilities: <claim capabilities>,
        outcomes: [{photoId:..., edit:{actual metadata...}|null}],
        flushEach: true|false}
Output lines: {complete: <actual worker request body>} then caller answers
{code:200, body:{success:true, remaining:N}} or {transportError:true}.
Final line: {done:{committed:N, failed:boolean, enabled:boolean}}.
No live credentials, HTTP or photo access.
"""
import contextlib
import json
import sys
from unittest.mock import patch
from test_worker_bounded import worker


def emit(data):
    sys.__stdout__.write(json.dumps(data, separators=(',', ':'))+'\n')
    sys.__stdout__.flush()


def main():
    request=json.loads(sys.stdin.readline())
    job=request['job']
    enabled=worker.supports_partial_retouch(request) and worker.pure_retouch_job(job)
    if not enabled:
        emit({'done':{'committed':0,'failed':False,'enabled':False}})
        return
    reporter=worker.PartialResultReporter(job,'https://web.invalid','fixture-key','fixture')
    def mock_http(url,key,body,**opts):
        assert url=='https://web.invalid/api/retouch-worker/complete'
        assert key=='fixture-key'
        emit({'complete':body})
        reply=json.loads(sys.stdin.readline())
        if reply.get('transportError'):
            raise OSError('synthetic dropped response')
        return reply['code'],reply['body']
    with patch.object(worker,'_http_json',side_effect=mock_http),patch.object(worker.time,'sleep'),contextlib.redirect_stdout(sys.stderr):
        for outcome in request['outcomes']:
            if reporter.failed:break
            reporter.add(outcome['photoId'],outcome.get('edit'))
            if request.get('flushEach'):reporter.flush_if_due(force=True)
        reporter.flush_if_due(force=True)
    emit({'done':{'committed':reporter.committed,'failed':reporter.failed,'enabled':True}})


if __name__=='__main__':main()
