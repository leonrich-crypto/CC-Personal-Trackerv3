# Leon's taste

A notebook of what Leon likes and dislikes in how the app looks and feels, learned from his
reactions over time. Read it before any design work. Add to it whenever he reacts to a design:
what he said, and what it means for the next change. Newest notes go at the bottom of each list.

## What he likes

- **A polished consumer fintech app**, not a developer tool. NerdWallet is the reference he picked
  ("nerdwallet would be good example"). Friendly, confident, clean.
- **Dark by default.** Navy background, slightly lighter rounded blocks, one green accent for main
  actions, money going down and progress.
- **Compact and app-like.** Small, dense blocks he can scan on a phone. Each tab opens on its
  numbers. Forms fold away behind a tap.
- **Short lists.** Paged, 5 at a time. Never long scrolling lists.
- **Fast motion.** Blocks rise in one after another, numbers count up. The whole entrance takes
  about half a second. Motion that feels native to iPhone.
- **Real numbers that are right.** He checks the app against his bank and notices when a balance,
  minimum or charge is off. Correctness is part of the design.
- **Plain words.** Sentence case, short labels that say what something means to him
  ("Set aside", "Safe to spend", "Minimum paid").
- **Clearing whole cards.** Given two payoff plans worth about the same, he leans toward the one
  that clears more cards (snowball), so plan screens should make "cards paid off" easy to see.
- **Design craft.** He went looking for design-engineering, animation and Apple design skills
  (Emil Kowalski's design engineering, animation review, layout-shift fixes, Apple's guidelines,
  mobile-native feel, Impeccable), so he cares about the details: smooth motion, no jumping
  layout, comfortable tap targets, native iPhone feel.
- **SBB design system** (Swiss railways, https://digital.sbb.ch/en/design-system/getting-started/intro/):
  he wants it followed closely (Dec 2026). What it says is in "SBB rules" below. Moving away from
  the current NerdWallet-style look is a redesign: show him the plan first.

- **Card faces like his bank app.** Dec 17, 2026: he showed his card app's list and said only the card face design was worth taking: each card as its own card in its colour, balance, last 4 and a status pill ("payment due", "no minimum due right now"). Nothing else from it.

- **Ice blue on graphite.** Dec 17, 2026: "idk if I like green anymore", then picked ice blue
  (#8CC3FC) over soft gold, lavender and teal, and asked to change the navy background; graphite
  (#111214) won over navy, black and slate. Blue = actions and progress; green only for good news.
- **The redesigned Overview.** Dec 17, 2026: "i love redesign front page" (cards first, one-line
  summaries that open on tap). He wanted those summary values coloured by meaning to read faster:
  green good news, amber worth a look, red a problem, plain when neutral.
- **A half-circle gauge for the credit score.** Dec 17, 2026: sent a Chase Credit Journey screenshot
  (orange-to-green arc, rating word and big score in the middle, "As of" date, list of score updates
  with +/- points) and asked for that instead of a small line chart.

- **Borrowing good layouts from other apps.** Dec 23, 2026: asked to include better UI layouts from
  other work and to be shown the result. Added a two-week due strip, a bar that shows where
  checking goes, and grouped rows. His reaction is not known yet.

## What he dislikes

- **Plain or generic screens.** Earlier versions got "looks so boring", "that looks so bad" and
  "ux design still looks like shit". A screen that's only correct isn't done.
- **Looking AI-generated.** Dec 17, 2026: "the overall feel of the app looks AI generated",
  "no taste at all". The tells: every section is the same rounded navy box, each box explains
  itself in a grey sentence, big numbers in every box compete, stock pieces (greeting, gauge,
  lightbulb tip, achievement toast), and many accent colours. Fewer boxes, one hero, quiet rest.
- **Huge hero type.** Dec 17, 2026: the 52px "May 2027" was "extremely big". Keep the hero around 32px.
- **Aggressive motion.** Dec 17, 2026: opening and closing "feels wonky, almost aggressive, not
  fluid". Things that open should glide (height eases, content fades); tab switches are a short
  crossfade, not a staggered rise with blur. Keep the big entrance for first load only.
- **The page showing below or through the tab bar.** The bar sits flush on the bottom edge, solid.
- **Oversized blocks and long lists.** Too much scrolling, too much padding.
- **Changes he can't see.** "I haven't seen this new bank thing", "any changes?", "my app hasn't
  updated yet". When something changes, it should be visible on his phone, and he should be told
  where to look. Small invisible fixes need pointing out.
- **Being asked to do technical steps.** He prefers that the work, pushing and deploying get done
  for him, with a short list of the few taps he needs to make.

## How he judges a design

- On his iPhone, as a Home Screen app, often within minutes of a change. Then sometimes on desktop.
- From screenshots: he sends his own and expects phone screenshots back (390×844, demo data only).
- Side by side: he asks "which is better" between two versions. Give a clear pick and one reason.

## SBB rules (read from digital.sbb.ch, Dec 2026)

Principles, eight in all. These four matter most for this app:
- **Reduced:** show as little as possible and as much as necessary. Only what the current step
  needs at the first level; hide the rest one tap away. (Matches his "compact, short lists".)
- **Self-explanatory:** guide him and speak his language; make wrong entries easy to fix.
- **Task-oriented:** design around the job (pay the right card, the right amount, on time).
- **Recognisable:** one consistent experience everywhere in the app.
- The other four: Appropriate (suits people's abilities), Holistic (whole context), Inclusive
  (usable by as many people as possible), User-centred (real users decide).

Colour:
- "Intentional reduction: colours are only used in a subtle way." Mostly white, greys and black;
  colour marks the important actions and navigation only. SBB's rough mix is 60% / 25% / 10% / 5%
  (main surface, secondary surface, text and lines, accent).
- SBB red `#EB0000` (`#C60018`, `#A20013` darker) is for important navigation. Its "safety"
  theme allows red only for errors.
- Greys from Milk `#F6F6F6` to Midnight `#151515` and Black; Charcoal `#212121`, Iron `#444444`,
  Metal `#767676`. Extra colours (greens, blues, orange and others) only for specific needs such
  as info boxes; on SBB's own sites they need approval.

Words: concise, clear, action-oriented. Buttons are 1 to 4 words that say what happens ("Save",
"Show message"), no explanations inside buttons. Links say where they lead. Sentence case.

Accessibility: text contrast at least 4.5:1, important non-text parts 3:1; touch targets at
least 44 × 44px; body text about 16px or larger, sans serif; works zoomed to 200%; clear keyboard
focus; dark mode included.

Fit with this app (open):
- Already in line: reduced and compact, sentence case, 44px targets, 4.5:1 contrast, dark mode.
- Would change: colour use. SBB keeps colour rare and neutral, with red as the action colour. This
  app uses green for actions and progress and red for money owed going up. Using red for actions
  in a debt app would clash with red meaning bad news, so a likely middle ground is SBB's
  restraint (neutral greys, colour only on the one main action and on status) while keeping
  green as the action colour. Leon picked this ("Keep green, calmer").
- SBB's own typeface isn't available for outside use (not checked on the site); Inter stays
  unless he says otherwise.

## Open questions

- (Decided Dec 17, 2026) SBB versus the NerdWallet-style look: **keep green, calmer.** Green
  stays the action and progress colour; follow SBB's restraint, with mostly neutral surfaces and
  colour only on the one main action per block and on good or bad status. No SBB red for actions.
