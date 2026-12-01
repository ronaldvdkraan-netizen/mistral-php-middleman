<?php
// Copy this file to config.php and fill in your values.
// config.php is gitignored, so the key never leaves the server.
return [
    // Mistral API key (https://console.mistral.ai/api-keys)
    'mistral_api_key' => 'YOUR_MISTRAL_API_KEY',

    // Upstream API base; the proxy only ever calls this host.
    'base_url' => 'https://api.mistral.ai',

    // Origin allowed by CORS. Set this to your JS app's origin in production,
    // e.g. 'https://chat.example.com' instead of '*'.
    'allowed_origin' => '*',

    // Only request paths starting with one of these prefixes are forwarded.
    'allowed_prefixes' => [
        '/v1/agents/',
        '/v1/conversations/',
        '/v1/workflows/',
    ],
];
