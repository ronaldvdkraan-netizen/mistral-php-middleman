<?php
// Pass-through proxy: your JS app calls this script, it injects the API key
// from config.php and forwards the request to the Mistral API.
//
// Usage from the browser:
//   proxy.php?endpoint=/v2/agents/sessions                    (POST; proxy injects agent_name)
//   proxy.php?endpoint=/v2/agents/sessions/<id>/commands      (POST a message)
//   proxy.php?endpoint=/v2/agents/sessions/<id>/events&cursor=<cursor>  (SSE stream)
declare(strict_types=1);

$configFile = __DIR__ . '/config.php';
if (!is_file($configFile)) {
    http_response_code(500);
    header('Content-Type: application/json');
    echo json_encode(['error' => 'config.php is missing; copy config.example.php to config.php and fill it in.']);
    exit;
}
$config = require $configFile;

// CORS headers are only emitted when allowed_origin is set. Set it to null
// (or omit the key) when another layer (web server, app framework) already
// sends Access-Control-Allow-Origin, to avoid a duplicate header.
if (!empty($config['allowed_origin'])) {
    header('Access-Control-Allow-Origin: ' . $config['allowed_origin']);
    header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type, Accept');
    header('Access-Control-Allow-Expose-Headers: Content-Type');
}
if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

$endpoint = '/' . ltrim((string)($_GET['endpoint'] ?? ''), '/');
if ($endpoint === '/') {
    header('Content-Type: application/json');
    echo json_encode([
        'service' => 'mistral-php-middleman',
        'usage' => 'GET/POST proxy.php?endpoint=/v2/agents/sessions  (or clean path /v2/agents/sessions)',
        'note' => 'API key and agent id are configured server-side in config.php',
    ]);
    exit;
}
$allowed = str_contains($endpoint, '..') === false;
if ($allowed) {
    $allowed = false;
    foreach (($config['allowed_prefixes'] ?? []) as $prefix) {
        if (str_starts_with($endpoint, $prefix)) {
            $allowed = true;
            break;
        }
    }
}
if (!$allowed) {
    http_response_code(400);
    header('Content-Type: application/json');
    echo json_encode(['error' => 'endpoint not allowed']);
    exit;
}

// The agent handle is not in the URL: for session creation the proxy injects
// the configured agent name into the JSON body, so it only exists in config.php.
$body = null;
if ($_SERVER['REQUEST_METHOD'] === 'POST' && $endpoint === '/v2/agents/sessions') {
    $body = file_get_contents('php://input');
    $decoded = json_decode($body ?: '', true);
    if (!is_array($decoded)) {
        $decoded = [];
    }
    $agentName = $config['agent_name'] ?? $config['agent_id'] ?? null;
    if (!empty($agentName)) {
        $decoded['agent_name'] = $agentName;
    }
    if (!isset($decoded['session_protocol'])) {
        $decoded['session_protocol'] = 'session_v1';
    }
    if (!isset($decoded['idempotency_key'])) {
        // Default for one-shot callers (e.g. curl). Clients that retry should
        // send their own stable key so a retry returns the same session.
        $decoded['idempotency_key'] = vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex(random_bytes(16)), 4));
    }
    $body = json_encode($decoded);
}

$query = $_GET;
unset($query['endpoint']);
$url = rtrim($config['base_url'], '/') . $endpoint . ($query ? '?' . http_build_query($query) : '');

$headers = [
    'Authorization: Bearer ' . $config['mistral_api_key'],
    'Accept: ' . ($_SERVER['HTTP_ACCEPT'] ?? 'application/json'),
];
if (isset($_SERVER['CONTENT_TYPE'])) {
    $headers[] = 'Content-Type: ' . $_SERVER['CONTENT_TYPE'];
}

$wantsStream = str_contains($_SERVER['HTTP_ACCEPT'] ?? '', 'text/event-stream');
if ($wantsStream) {
    while (ob_get_level() > 0) { ob_end_clean(); }
    set_time_limit(0);
    ini_set('zlib.output_compression', 'Off');
    header('Content-Type: text/event-stream');
    header('Cache-Control: no-cache');
    header('X-Accel-Buffering: no'); // disable buffering when behind nginx
}

$options = [
    CURLOPT_CUSTOMREQUEST => $_SERVER['REQUEST_METHOD'],
    CURLOPT_HTTPHEADER => $headers,
    CURLOPT_TIMEOUT => 0,
    CURLOPT_CONNECTTIMEOUT => 10,
];
if ($wantsStream) {
    $options[CURLOPT_WRITEFUNCTION] = function ($ch, $chunk) {
        echo $chunk;
        flush();
        return strlen($chunk);
    };
} else {
    $options[CURLOPT_RETURNTRANSFER] = true;
}
if (in_array($_SERVER['REQUEST_METHOD'], ['POST', 'PUT', 'PATCH'], true)) {
    $options[CURLOPT_POSTFIELDS] = $body !== null ? $body : file_get_contents('php://input');
}

$ch = curl_init($url);
curl_setopt_array($ch, $options);
$body = curl_exec($ch);
$status = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
$contentType = curl_getinfo($ch, CURLINFO_CONTENT_TYPE);
$error = curl_error($ch);
curl_close($ch);

if ($error !== '') {
    if (!$wantsStream) {
        http_response_code(502);
        header('Content-Type: application/json');
        echo json_encode(['error' => 'upstream request failed', 'detail' => $error]);
    }
    exit;
}

if (!$wantsStream) {
    http_response_code($status > 0 ? $status : 200);
    if (is_string($contentType) && $contentType !== '') {
        header('Content-Type: ' . $contentType);
    }
    echo $body;
}
