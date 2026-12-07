# HumanSignal submission and demo brief

## Copy-ready Loops fields

| Field | Suggested entry |
| --- | --- |
| Project | HumanSignal |
| Tagline | Real people. Real insights. Verifiable participation. |
| Short description | Collect one response per verified person and turn customer feedback into reports a buyer can verify. |
| Problem | Small businesses need to know whether customer feedback came from distinct people before acting on it. |
| Solution | An operator creates a research campaign, verified participants send signed responses, and HumanSignal accepts one response per human per campaign. A buyer can purchase the resulting report on Celo and check the receipt. |
| Target users | Small businesses and research operators collecting customer feedback. Temi Van's rice-quality study is a proposed pilot. |
| Sponsor integration | Self Agent ID gates responses and report requests. HumanSignal resolves a registry-backed human identifier for campaign uniqueness. It uses Celo mainnet x402 in USDC, canonical ERC-8004 ID 10301 and ERC-8021 tag `celo_7a91fd2c3632`. |
| Implementation | Node.js and SQLite record campaigns, accepted responses and purchase reservations. Self verifies each signed request. x402 binds an authorization to the authenticated payer and campaign purchase. The seller checks the Celo receipt before report delivery. |
| Website | https://humansignal.isholadigital.tech/ |
| Public repo | https://github.com/ScapeXYZ/HumanSignal. |
| Track | Self Agent ID: Verified Agent Payments |
| Self Agent ID | `280` on Celo mainnet `42220`. [Registry lookup](https://agent-api.self.xyz/api/agent/info/42220/280) |
| ERC-8004 and attribution | `10301` on Celo mainnet. `celo_7a91fd2c3632`. [Tagged registration receipt](https://celoscan.io/tx/0x8a135319a1f3ffa0f883461f2348ce084fa5a0495d197482debe15c4186113ff) |
| Seller PayTo | `0x29EB3a22d8F95d70ce0f1dcbE2F7E8c82A59D815`. Verify the saved Loops enrollment. |
| Self verification source | [Request gate](https://github.com/ScapeXYZ/HumanSignal./blob/21b461699b6df75a72158132780958ae9490e557/src/service.ts#L56) · [Campaign human limit](https://github.com/ScapeXYZ/HumanSignal./blob/21b461699b6df75a72158132780958ae9490e557/src/campaign-http.ts#L90) |
| x402 payment hash | `0xff0ccf44d4dba0e673e7e4b0ff4382c6817eb1f6a80171d605e4d512018bef6e`. [Earlier team-controlled integration settlement](https://celoscan.io/tx/0xff0ccf44d4dba0e673e7e4b0ff4382c6817eb1f6a80171d605e4d512018bef6e) |
| Production evidence | [Public proof](https://humansignal.isholadigital.tech/proof) · [Unpaid production verification](../ELIGIBILITY.md#unpaid-production-integration-proof) · [Deterministic test evidence](../test/campaign.test.ts#L254) |
| Demo video and X announcement | Record the clip below. Add the actual public video and X post URLs after publishing. |
| Pilot status | Production is live. The team verified a paid snapshot probe and an unpaid production quote. Same-human campaign rejection is covered by deterministic tests. A live campaign, independent purchase and live reward or anchor evidence remain pending. |

## Record a 75–85 second clip

The public event rules require a demo clip and a tagged X post. I found no official duration limit on the public event page. Confirm any numeric cap shown in the signed-in submission form before upload. The timestamps below target about 80 seconds. [Official event and Self track rules](https://www.loops.house/agents-open-for-business)

| Timing | Shot and narration |
| --- | --- |
| 0–12s | Open the live Home page. “Businesses need to know they heard from different people. HumanSignal collects one response per verified person and turns the answers into a traceable report.” |
| 12–28s | Open Workspace, Participate and Reports. “The operator drafts and opens a funded campaign. Participants can read the questions, download their answers and submit through a signed Self client. After closure, buyers can request a quote and open the saved report.” Show the signed-out workspace and campaign lookup screens. |
| 28–48s | Show the verified public integration output. “This is the live Celo snapshot probe. Unsigned and invalid requests return 401. Agent 280 receives a 402 quote for 0.01 USDC. The production check stopped at the quote.” Keep signing credentials and headers off-screen. |
| 48–62s | Show the same-human test and its assertions. “This deterministic fixture uses real SDK signatures with a simulated Self registry and disposable SQLite. Two agents for the same human get 200 and 409 in one campaign. A second campaign has its own limit.” |
| 62–80s | Show the earlier Celo settlement receipt and separate tagged registration receipt. “The earlier team-controlled test paid 0.01 USDC and unlocked the snapshot report. The deployed service has ERC-8004 identity 10301. Customer pilot evidence is pending.” |

Use the already captured production result below as a title card or narrate the existing evidence. If recording a live terminal demonstration, prepare the protected buyer environment privately using the [unpaid README proof](../README.md#live-application-and-how-to-test). Use the command without any payment flag.

```text
Production, unpaid — Agent 280 — request f987bdbe-da2b-4308-8e02-1e86a71a717f
401 unsigned; no payment quote
402 Self verified; quote matches Loops PayTo and 0.01 Celo USDC
401 invalid signature; self_authentication_failed
```

For the deterministic test shot:

```powershell
node --import tsx --test --test-name-pattern 'Self SDK denies unsigned|concurrent SDK-verified identities' test/campaign.test.ts
```

Show both passing tests and the `200` / `409 duplicate_human` assertions. No production data is needed to record this clip. The operator screenshot shows sign-in deliberately. Campaign lookup screens expect an invitation ID. The app does not publish a list of sample campaigns.

## X post draft

> We built HumanSignal for @Celo’s Agents Open for Business hackathon. @selfxyz verifies who can respond, and each person can answer once per campaign. The demo shows an invalid signature rejected and a verified buyer receiving an x402 quote.
>
> https://github.com/ScapeXYZ/HumanSignal./tree/main

Attach the actual demo clip. A team member posts it and supplies the public URL to Loops.

## Requirements and judging

| Requirement | Readiness |
| --- | --- |
| Public repository, Celo mainnet, canonical ERC-8004, attribution | Evidence available in the pinned source and receipts. |
| Registered Self Agent ID on Celo mainnet | Agent ID 280 verified. Include the numeric ID and registry lookup. |
| At least one Celo native-facilitator x402 payment | Submit the earlier team-controlled hash above. |
| Self identity changes who is served | Submit the exact verifier source line and the production denial and quote evidence. |
| Demo shows a verified payment, an unverified rejection and the shared per-human limit where applicable | Receipt and rejection evidence available. The duplicate limit is demonstrated with simulated registry fixtures. A live duplicate-campaign demonstration and a published final clip are unconfirmed. |
| Public X post with clip, repo and tags | Owner action. Confirm the event's @Celo and @CeloDevs follow requirement separately. |
| x402 PayTo and final Loops submission | Owner action. Open the existing HumanSignal entry, save the exact PayTo, submit the entry and reopen it to verify both persisted. A draft alone does not confirm enrollment. |

The published deadline is **December 7 at 09:00 UTC / 10:00 WAT**. Judging weights for this track are integration quality (30%), innovation and value (30%), a named user and real job done (25%), and real use (15%). The existing receipts demonstrate integration. The proposed pilot has yet to establish the last two outcomes. Submit the available evidence without waiting for optional reward, anchoring or CI improvements. [Official event rules](https://www.loops.house/agents-open-for-business)
