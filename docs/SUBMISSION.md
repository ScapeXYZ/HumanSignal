# HumanSignal submission and demo brief

## Copy-ready Loops fields

| Field | Suggested entry |
| --- | --- |
| Project | HumanSignal |
| Tagline | Real people. Real insights. Verifiable participation. |
| Short description | HumanSignal is a verified feedback platform. Collect one accepted response per verified person per campaign and turn feedback into research with traceable evidence. |
| Problem | Teams making product and business decisions need to know whether their feedback came from distinct people and be able to trace findings to accepted responses. |
| Solution | An operator creates a research campaign. Participants connect a wallet, verify with Self QR or the mobile link when needed, and sign their feedback in the browser. HumanSignal accepts one response per verified person per campaign. A buyer can purchase the report on Celo and check the receipt. |
| Target users | Traditional businesses, brands, Web3 projects, and teams building digital or AI products. Autonomous AI agents can buy closed-campaign reports through the supported signed client. |
| Sponsor integration | Self Agent ID gates responses and report requests. HumanSignal resolves a registry-backed human identifier for campaign uniqueness. It uses Celo mainnet x402 in USDC, canonical ERC-8004 ID 10301 and ERC-8021 tag `celo_7a91fd2c3632`. |
| Implementation | Node.js and SQLite record campaigns, accepted responses and purchase reservations. Self verifies each signed request. x402 binds an authorization to the authenticated payer and campaign purchase. The seller checks the Celo receipt before report delivery. |
| Website | https://humansignal.isholadigital.tech/ |
| Public repo | https://github.com/ScapeXYZ/HumanSignal. |
| Track | Self Agent ID: Verified Agent Payments |
| Self Agent ID | `280` on Celo mainnet `42220`. [Registry lookup](https://agent-api.self.xyz/api/agent/info/42220/280) |
| ERC-8004 and attribution | `10301` on Celo mainnet. `celo_7a91fd2c3632`. [Tagged registration receipt](https://celoscan.io/tx/0x8a135319a1f3ffa0f883461f2348ce084fa5a0495d197482debe15c4186113ff) |
| Seller PayTo | `0x29EB3a22d8F95d70ce0f1dcbE2F7E8c82A59D815`. Verify the saved Loops enrollment. |
| Self verification source | [Request gate](https://github.com/ScapeXYZ/HumanSignal./blob/e32c113090a35d96442add168824c432f9016636/src/service.ts#L74) · [Campaign human limit](https://github.com/ScapeXYZ/HumanSignal./blob/e32c113090a35d96442add168824c432f9016636/src/campaign-http.ts#L95) |
| x402 payment hash | `0xff0ccf44d4dba0e673e7e4b0ff4382c6817eb1f6a80171d605e4d512018bef6e`. [Earlier team-controlled integration settlement](https://celoscan.io/tx/0xff0ccf44d4dba0e673e7e4b0ff4382c6817eb1f6a80171d605e4d512018bef6e) |
| Production evidence | [Public proof](https://humansignal.isholadigital.tech/proof) · [Unpaid production verification](../ELIGIBILITY.md#unpaid-production-integration-proof) · [Deterministic test evidence](../test/campaign.test.ts#L334) |
| Demo video and X announcement | Use the prepared captioned evidence clip and X copy below. Add the actual public video and X post URLs after publishing. |
| Pilot status | The browser participant experience is deployed. A browser-only fixture checked the official QR handoff. Same-human rejection is covered by deterministic tests. The team verified a paid snapshot probe and an unpaid production quote. Independent participant testing, live research, payouts, and independent purchases are deferred until after submission. Self verifies eligibility and identity control. Answer accuracy requires separate evidence. |

**Account access update.** The current app adds **Open app → Verify with Self**. Production Chrome verified that a disposable wallet receives the official Self QR only after requesting verification. It stopped before phone verification. Signed login and wallet-scoped history were tested locally with an isolated registry fixture. Operator authorization and buyer checkout remain separate. The prepared demo clip documents the already-verified integration evidence. [Account release checks](../test/RESULTS.md#self-first-account-release-h54-and-h55)

## Publish the prepared demo

Upload the 65-second captioned evidence clip, `HumanSignal-integration-demo.mp4`. It uses genuine deployed screens, the unpaid production check, the offline duplicate-human test, and the earlier team-controlled Celo settlement. Attach it to the tagged X post. If Loops requests a separate video URL, upload the same file to a video host with public viewing or link-only access and check the link in a signed-out browser. Reopen the submitted Loops entry and verify the PayTo and evidence URLs.

## Optional narrated recording guide

The public event rules require a demo clip and a tagged X post. I found no official duration limit on the public event page. Confirm any numeric cap shown in the signed-in submission form before upload. The timestamps below target about 80 seconds. [Official event and Self track rules](https://www.loops.house/agents-open-for-business)

| Timing | Shot and narration |
| --- | --- |
| 0–12s | Open the live Home page. “Businesses need to know they heard from different people. HumanSignal collects one response per verified person and turns the answers into a traceable report.” |
| 12–28s | Open Workspace, Participate and Reports. “The operator opens a funded campaign. Participants connect a wallet, verify through Self when needed, and sign their feedback in the browser. After closure, buyers can request a quote.” Show the signed-out workspace and campaign lookup screens. Label the browser QR smoke test as a fixture and say that the live phone and response test is pending. |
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

> HumanSignal helps businesses, brands and AI teams collect one response per verified person per campaign. Our @Celo @CeloDevs demo shows @selfxyz identity gating and a team-tested x402 payment. The live pilot is deferred.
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

## Competitive verification follow-ups

- [x] **H4.1 — Reward wallet setup and finalized funding.** Dedicated wallet and production address configured. Both owner funding transfers were canonical and finalized at Celo block `84717941`. The wallet held `0.135717 USDC` and `1.937394865 CELO` at that block. The approved pilot budget remains `0.10 USDC`. This is wallet funding evidence only. [USDC transfer](https://celoscan.io/tx/0x33824837c247ec55b2d3c19b17090a2807b43b00d6e98a1097feb0ddef35ea15) · [CELO transfer](https://celoscan.io/tx/0xde4c9a77cdf63ab4a2654a75124055c5b85f319d0aaa84ad50cd048a1b9a6b6f)
- [ ] **H6.1 — Genuine participant onboarding.** Confirm the owner-approved objective, obtain informed consent, check independence separately, and verify the participant's public Self Agent ID and associated agent address on Celo mainnet.
- [ ] **H6.2 — One-person pilot.** Invitation title “Make HumanSignal easier to use.” Objective “Find out whether a first-time participant can understand and complete the feedback submission process.” Question “What was easy or confusing when you submitted your feedback?” Target one consenting participant. Reward and total budget are each 0.10 Celo USDC. The title belongs in the invitation message. Draft creation awaits tester confirmation; opening requires explicit owner approval.
- [ ] **H5.2 — Browser Self Agent ID onboarding. DEPLOYED — LIVE TEST PENDING.** The official QR and mobile handoff were checked with a browser-only fixture and disposable wallet. Confirm the resulting Celo Agent ID after a consenting tester completes Self verification.
- [ ] **H5.3 — Browser feedback. DEPLOYED — LIVE TEST PENDING.** Verify a genuine browser-wallet signature and accepted response in an authorized campaign. Replay, tampering and duplicate-human tests are deterministic evidence. [Deployment verification](../test/RESULTS.md#browser-participant-release-h52-and-h53)

- [ ] **H6.3A — Live same-human duplicate rejection.** Where two genuine verified agents owned by the same consenting human are available, demonstrate one accepted response and one `409 duplicate_human` in an approved campaign. Keep personal details and raw responses private. The existing fixture test is separate evidence.
- [ ] **H4.3A — Modified report rejection.** Demonstrate the existing independent verifier accepting the original report and rejecting a modified copy against the same commitment evidence. Label offline fixture evidence and live anchor evidence accurately.
- [ ] **H6.6 — Genuine customer outcome.** With the customer's consent, document the job completed, their feedback and one measurable outcome. Record who supplied the evidence and distinguish observations from claims about broader traction.
