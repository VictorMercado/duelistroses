package game

import (
	"context"
	"testing"

	"duelistRoses/auth"
	"duelistRoses/bot"
	"duelistRoses/content"
	"duelistRoses/db"
	"duelistRoses/game/engine"
)

// TestBotDecksCrushStarterDecks pits every one of the 10 bot-exclusive boss
// decks against starter decks (both going first and going second) with the
// identical Heuristic AI on both sides, verifying that the new bot decks
// dominate starter decks.
func TestBotDecksCrushStarterDecks(t *testing.T) {
	dir := t.TempDir()
	database := db.OpenTemp(t)
	accounts, err := auth.New(dir, database, "http://test", nil)
	if err != nil {
		t.Fatal(err)
	}
	library, err := content.New(dir, database, dir, accounts)
	if err != nil {
		t.Fatal(err)
	}

	cat := library.Catalog()
	botDecks := library.BotDecks()
	starters := library.StarterDecks()
	if len(botDecks) != 10 || len(starters) == 0 {
		t.Fatalf("botDecks=%d starters=%d", len(botDecks), len(starters))
	}

	ai := bot.Heuristic{}
	botWins, starterWins := 0, 0
	total := 0

	for i, bd := range botDecks {
		for gameIdx := range 2 {
			st := starters[(i+gameIdx)%len(starters)]
			botSeat := gameIdx // 0 = bot goes first, 1 = starter goes first
			var seats []engine.SeatSetup
			if botSeat == 0 {
				seats = []engine.SeatSetup{
					{Team: 0, Deck: bd.Cards, Leader: bd.LeaderNum},
					{Team: 1, Deck: st.Cards, Leader: st.LeaderNum},
				}
			} else {
				seats = []engine.SeatSetup{
					{Team: 0, Deck: st.Cards, Leader: st.LeaderNum},
					{Team: 1, Deck: bd.Cards, Leader: bd.LeaderNum},
				}
			}

			cfg := engine.DefaultConfig(7)
			cfg.DestinyPool = content.DestinyPool
			g := engine.New(cfg, cat, nil, seats, int64(1000+i*17+gameIdx))

			for step := 0; g.Phase == engine.PhasePlaying && step < 4000; step++ {
				actor := g.Turn
				if g.Pending != nil {
					actor = g.Pending.Seat
				}
				legal := g.LegalActions(actor)
				dec := ai.Choose(context.Background(), bot.Observation{
					Seat:  actor,
					View:  g.ViewFor(actor),
					Legal: legal,
					Card:  cat.Card,
					Fuse:  cat.Fuse,
				})
				if err := g.Apply(actor, legal[dec.Index]); err != nil {
					t.Fatalf("deck %s step %d: %v", bd.ID, step, err)
				}
				g.TakeEvents()
			}
			total++
			if g.WinnerTeam == botSeat {
				botWins++
			} else if g.WinnerTeam >= 0 {
				starterWins++
			}
		}
	}

	t.Logf("OP Bot Decks vs Starter Decks (same AI, balanced first/second): %d-%d out of %d games (%.1f%% winrate)",
		botWins, starterWins, total, 100*float64(botWins)/float64(total))
	if botWins < 15 {
		t.Fatalf("expected OP bot decks to win at least 75%% against starters, got %d/%d", botWins, total)
	}
}
