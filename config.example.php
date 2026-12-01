<?php
// Copy this file to config.php and fill in your values.
// config.php is gitignored, so the key never leaves the server.
return [
    // Mistral API key (https://console.mistral.ai/api-keys)
    'mistral_api_key' => 'YOUR_MISTRAL_API_KEY',

    // Your managed agent id (ag-...) or its name (e.g. 'animation-agent').
    // The proxy rewrites the <segment> in any /v1/agents/<segment>/... or
    // /v2/agents/<segment>/... path to this value, so the browser only ever
    // uses the 'default' placeholder.
    'agent_id' => 'ag-...',

    // Upstream API base; the proxy only ever calls this host.
    // Default Mistral API. For a custom managed-agent control plane, use its
    // root without the /v2 suffix, e.g. 'https://agent-api.animatiestudiolim.nl'
    // (endpoints below are /v2/agents/..., so the full URL becomes
    // https://agent-api.animatiestudiolim.nl/v2/agents/...).
    'base_url' => 'https://api.mistral.ai',

    // Origin allowed by CORS. Set this to your JS app's origin in production,
    // e.g. 'https://chat.example.com' instead of '*'.
    'allowed_origin' => '*',

    // Only request paths starting with one of these prefixes are forwarded.
    'allowed_prefixes' => [
        '/v1/agents/',
        '/v1/conversations/',
        '/v1/workflows/',
        '/v2/agents/',
    ],
];
