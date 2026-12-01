<?php
// Backwards-compatible wrapper for the earlier stream.php interface:
//   stream.php?session=<execution_id>&last=<broker_sequence>
// maps to proxy.php?endpoint=/v1/workflows/executions/<id>/stream&last_event_id=<n>
declare(strict_types=1);

$_GET['endpoint'] = '/v1/workflows/executions/' . rawurlencode((string)($_GET['session'] ?? '')) . '/stream';
if (($_GET['last'] ?? '') !== '') {
    $_GET['last_event_id'] = (string)(int)$_GET['last'];
}
unset($_GET['session'], $_GET['last']);
$_SERVER['HTTP_ACCEPT'] = 'text/event-stream';

require __DIR__ . '/proxy.php';
