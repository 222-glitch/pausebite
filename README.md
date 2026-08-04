# PauseBite

The 90 seconds before you order.

A small web app for the moment you're about to order takeout. It asks four quick
questions, works out whether the urge is real hunger, a sensory craving, emotional
load, or plain habit — and gives you one thing you can do right now instead.

It won't tell you to quit takeout. Ordering after a pause still counts as a win,
because you're the one deciding.

## Try it

<https://222-glitch.github.io/pausebite/>

Works offline once loaded. Add it to your home screen and it behaves like an app.

### Make it open itself (iOS 17+)

The point is not having to *remember* to use it:

Shortcuts → Automation → New → App → pick Uber Eats / DoorDash / Fantuan →
"Is Opened" → **Run Immediately** (turn off "Ask Before Running") → New Blank
Automation → **Open URLs** → paste the link above.

Now it steps in front of the delivery app every time. It does not lock the app —
one swipe gets past it. That's deliberate: it's a pause, not a wall.

Android: add the link to your home screen next to your delivery apps.

## How it decides

| Path | Fires when | Timer |
|---|---|---|
| A — real hunger | hunger ≥ 7 | 12 min (eat something first, then re-decide) |
| C — emotional | hunger ≤ 4 + stressed / tired / lonely | 10 min |
| B — sensory | hunger ≤ 4 + a sensation picked | 20 min (match the texture at home) |
| D — habit | bored / can't cook / "just want to order" | 10 min |

Priority when several apply: A > C > B > D.

## Privacy

Everything stays in your browser's localStorage. No account, no backend, no
network calls, no analytics. Export or delete your data any time from Settings.

## Run it locally

```
python serve.py 8890
```

Tests: `node tests/test_logic.mjs`

## Not medical advice

PauseBite is not a medical or mental-health service. If you're in treatment for an
eating-related condition, talk to your professional first.

## Licence

MIT
