# Privacy Policy

_Last updated: 2026-11-27_

Reviewly (including the Mac App Store edition, "Reviewly for GitHub") is a desktop app for reviewing GitHub pull requests. It is built so that your data stays between you, GitHub, and the services you choose.

## What we collect

Nothing. Reviewly has no server, no accounts of its own, no analytics, no telemetry, and no advertising. The developer never receives your code, your pull requests, or any information about how you use the app.

## What the app stores on your Mac

- **Your GitHub sign-in token**, in the macOS Keychain.
- **Your optional AI API key**, in your operating system's credential store.
- **A local cache** of the pull requests, reviews and comments you open, in a database inside the app's own container, so lists load instantly and survive a flaky connection.
- **Your preferences**, such as theme, watched repositories and AI settings.

Deleting the app removes all of it.

## Who the app talks to

- **GitHub** (github.com, or the GitHub Enterprise Server you sign in to), to list pull requests and to post the reviews and comments you write. GitHub's own privacy policy applies to that data.
- **The AI provider you select.** AI features send the pull request description, diff excerpts and any relevant conversation to your selected CLI or configured OpenAI-compatible endpoint. A CLI can forward that content to its own service. That provider's privacy policy applies to what it receives.
- **The Codex model catalog.** When Codex is selected in AI settings, the local Codex CLI can check its current model catalog with its configured provider. Reviewly supplies only the catalog request.
- **Background AI features are optional.** Read ahead can send pull request descriptions and diff excerpts, including from private repositories, when you open the Inbox after enabling it for the selected provider or endpoint. The automatic tour can send pull request content when you open a pull request after enabling it in Settings.

No other network requests are made.

## Children

Reviewly is a developer tool and is not directed at children.

## Changes

If this policy changes, the new version will be published at this address with a new date.

## Contact

Questions: open an issue at https://github.com/volnei/reviewly/issues.
