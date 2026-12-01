<?php
// Copy this file to config.php and fill in your values.
// config.php is gitignored, so the key never leaves the server.
return [
    // Mistral API key (https://console.mistral.ai/api-keys)
    'mistral_api_key' => 'YOUR_MISTRAL_API_KEY',

    // Your managed agent's NAME (the stable handle, e.g. 'my-agent'). The
    // proxy injects this as agent_name into POST /v2/agents/sessions bodies,
    // so the browser never needs to know it. (ag-... ids change on every
    // redeploy; the name does not.)
    'agent_name' => 'your-agent-name',

    // Upstream API base; the proxy only ever calls this host. This must be
    // the service that actually implements /v2/agents/... — for Mistral
    // cloud managed agents that is 'https://api.mistral.ai' (the control
    // plane is https://api.mistral.ai/v2/agents/...). Do NOT set this to the
    // host where proxy.php itself is deployed (e.g. your own app server):
    // that host only serves the middleman, and forwarding to it yields 404.
    // Use a custom URL only if that host really serves the v2 agents API
    // (on-prem control plane); give its root without the /v2 suffix.
    'base_url' => 'https://api.mistral.ai',

    // Origin allowed by CORS, e.g. 'https://chat.example.com'. Set to null
    // (or omit the key) to make the proxy emit NO CORS headers at all — use
    // that when your web server / app framework already sends
    // Access-Control-Allow-Origin itself, so the header is not duplicated.
    'allowed_origin' => '*',

    // Only request paths starting with one of these prefixes are forwarded.
    'allowed_prefixes' => [
        '/v2/agents/',
    ],
];
