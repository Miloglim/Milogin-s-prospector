# Prospector QYN OS Agent Integration

## Goal

Expose a backend-only `qyn-os-sales` logical assistant in Prospector center. A request uses the signed-in center user's own encrypted KB credentials to resolve that user's published `sell-agent-navigator` Agent and call its stream endpoint.

## Non-goals

- No renderer or customer-detail UI in this slice.
- No hard-coded personal Agent ID.
- No raw KB token in Prospector desktop, renderer, prompts or logs.
- No direct call from desktop to QYN OS desktop/BFF.
- No automatic email send, customer write or order write.

## Contract

- Static agents remain `navigator` and `prospector`.
- `qyn-os-sales` is dynamic: the center finds it through `GET /me/agents` using the current user's fresh KB access token.
- The exact published Agent name defaults to `sell-agent-navigator` and can be overridden by `CENTER_QYN_OS_AGENT_NAME`.
- Missing, ambiguous or unpublished Agent returns a typed KB error.
- Chat uses the existing `POST /api/ai/kb/chat` route and SSE relay.
- The existing encrypted refresh/test-token storage remains unchanged; access tokens are ephemeral.

## Steps

1. Add the dynamic Agent descriptor and type guards in `server/core/ai-kb.ts`.
2. Refactor the service refresh path to return both ephemeral access token and test token.
3. Resolve the current user's QYN OS Agent from `/me/agents` and cache it briefly.
4. Validate direct chat via injected fetch tests.
5. Run focused tests and TypeScript checks.

## Verification

- Static Agent behavior remains unchanged.
- QYN OS Agent lookup rejects missing and ambiguous names.
- Chat sends the resolved Agent ID and current user's test token.
- Context remains capped at the existing limit.
- No token appears in error messages or logs.

## Rollback

- Remove the `qyn-os-sales` descriptor and dynamic resolver.
- Existing `navigator` and `prospector` behavior remains independent.
