package engine

import (
	"maps"
	"math/rand"
	"slices"
)

// Clone returns an independent deep copy of the game state, sharing only the
// immutable Catalog, CardDef, and Effect definitions. Used by the sandbox to
// snapshot every step for time-travel and event replay.
func (g *Game) Clone() *Game {
	if g == nil {
		return nil
	}
	cfg := g.Cfg
	cfg.DestinyPool = slices.Clone(g.Cfg.DestinyPool)

	out := &Game{
		Cfg:             cfg,
		Cat:             g.Cat,
		Tiles:           maps.Clone(g.Tiles),
		Board:           make(map[Pos]*Card, len(g.Board)),
		Cards:           make(map[int]*Card, len(g.Cards)),
		Turn:            g.Turn,
		TurnCount:       g.TurnCount,
		Round:           g.Round,
		playedThisRound: maps.Clone(g.playedThisRound),
		QuietTurns:      g.QuietTurns,
		Phase:           g.Phase,
		WinnerTeam:      g.WinnerTeam,
		Unlimited:       g.Unlimited,
		nextID:          g.nextID,
		shielded:        maps.Clone(g.shielded),
		beat:            g.beat,
		beatHold:        g.beatHold,
	}
	if g.rng != nil {
		out.rng = rand.New(rand.NewSource(g.rng.Int63()))
	}
	if g.destinyRng != nil {
		out.destinyRng = rand.New(rand.NewSource(g.destinyRng.Int63()))
	}

	seen := make(map[*Card]*Card, len(g.Cards))
	var cloneCard func(*Card) *Card
	cloneCard = func(c *Card) *Card {
		if c == nil {
			return nil
		}
		if existing, ok := seen[c]; ok {
			return existing
		}
		cp := *c
		cp.Materials = slices.Clone(c.Materials)
		cp.Granted = slices.Clone(c.Granted)
		cp.KnownBy = slices.Clone(c.KnownBy)
		seen[c] = &cp
		cp.Absorbed = cloneCard(c.Absorbed)
		return &cp
	}

	for id, c := range g.Cards {
		out.Cards[id] = cloneCard(c)
	}
	for pos, c := range g.Board {
		out.Board[pos] = cloneCard(c)
	}
	out.credited = cloneCard(g.credited)
	out.battleFoe = cloneCard(g.battleFoe)

	out.Seats = make([]*Seat, len(g.Seats))
	for i, s := range g.Seats {
		if s == nil {
			continue
		}
		sc := *s
		sc.Deck = slices.Clone(s.Deck)
		sc.Graveyard = slices.Clone(s.Graveyard)
		sc.RarityBase = maps.Clone(s.RarityBase)
		sc.CardPoints = maps.Clone(s.CardPoints)
		sc.Unlocked = maps.Clone(s.Unlocked)
		if s.Hand != nil {
			sc.Hand = make([]*Card, len(s.Hand))
			for j, hc := range s.Hand {
				sc.Hand[j] = cloneCard(hc)
			}
		}
		out.Seats[i] = &sc
	}

	if g.Pending != nil {
		pc := *g.Pending
		pc.source = cloneCard(g.Pending.source)
		if g.Pending.Options != nil {
			pc.Options = make([]Choice, len(g.Pending.Options))
			for i, opt := range g.Pending.Options {
				optCopy := opt
				optCopy.Num = cloneIntPtr(opt.Num)
				optCopy.From = cloneIntPtr(opt.From)
				optCopy.Slot = cloneIntPtr(opt.Slot)
				optCopy.Seat = cloneIntPtr(opt.Seat)
				pc.Options[i] = optCopy
			}
		}
		out.Pending = &pc
	}

	if len(g.events) > 0 {
		out.events = CloneEvents(g.events)
	}
	if g.chain != nil {
		ch := slices.Clone(*g.chain)
		out.chain = &ch
	}

	return out
}

func cloneIntPtr(p *int) *int {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

// CloneEvents returns a deep copy of an event slice.
func CloneEvents(events []Event) []Event {
	if events == nil {
		return nil
	}
	out := make([]Event, len(events))
	for i, e := range events {
		e.Num = cloneIntPtr(e.Num)
		e.Steps = slices.Clone(e.Steps)
		out[i] = e
	}
	return out
}
