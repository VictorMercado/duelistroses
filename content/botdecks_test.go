package content

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"duelistRoses/auth"
	"duelistRoses/db"
)

func TestBotDecksValidAndBlockedForPlayers(t *testing.T) {
	dir := t.TempDir()
	database := db.OpenTemp(t)
	accounts, err := auth.New(dir, database, "http://test", nil)
	if err != nil {
		t.Fatal(err)
	}
	s, err := New(dir, database, dir, accounts)
	if err != nil {
		t.Fatal(err)
	}

	bots := s.BotDecks()
	if len(bots) != 10 {
		t.Fatalf("expected 10 bot decks, got %d", len(bots))
	}

	starterIDs := map[string]bool{}
	for _, st := range s.StarterDecks() {
		starterIDs[st.ID] = true
		if st.BotOnly {
			t.Errorf("starter deck %q marked BotOnly", st.ID)
		}
		if _, err := s.BotDeck(st.ID); err == nil {
			t.Errorf("BotDeck accepted human starter deck %q", st.ID)
		}
	}

	seen := map[string]bool{}
	cat := s.Catalog()
	for _, d := range bots {
		if seen[d.ID] {
			t.Errorf("duplicate bot deck id %q", d.ID)
		}
		seen[d.ID] = true
		if starterIDs[d.ID] {
			t.Errorf("bot deck %q leaked into StarterDecks()", d.ID)
		}
		if !d.BotOnly || d.IsPublic || d.Starter {
			t.Errorf("bot deck %q has wrong flags: botOnly=%v public=%v starter=%v", d.ID, d.BotOnly, d.IsPublic, d.Starter)
		}
		if problem := CheckDeck(cat, d.Name, d.LeaderNum, d.Cards, d.Fusions); problem != "" {
			t.Errorf("bot deck %q invalid: %s", d.ID, problem)
		}
		if d.DeckCost < 1650 {
			t.Errorf("bot deck %q cost %d is too low to be OP", d.ID, d.DeckCost)
		}
		for _, num := range d.Cards {
			if !cat.Working(num) {
				t.Errorf("bot deck %q contains unimplemented card %d (%s)", d.ID, num, cat.Card(num).Name)
			}
		}

		// Human players must never be able to fetch or play a bot deck.
		if _, err := s.Deck(d.ID, "human-1"); !errors.Is(err, ErrNotFound) {
			t.Errorf("Deck(%q) allowed human lookup: %v", d.ID, err)
		}
		if _, err := s.PlayableDeck(d.ID, "human-1"); err == nil {
			t.Errorf("PlayableDeck(%q) allowed human player to select bot deck", d.ID)
		}

		// Bots can select each of the 10 decks explicitly.
		picked, err := s.BotDeck(d.ID)
		if err != nil || picked.ID != d.ID {
			t.Errorf("BotDeck(%q): %v", d.ID, err)
		}
	}

	// Empty id deals a random bot deck.
	randBot, err := s.BotDeck("")
	if err != nil || !randBot.BotOnly {
		t.Fatalf("BotDeck(\"\"): %v %+v", err, randBot)
	}

	// GET /api/decks/bot returns 10 summaries without exposing the 40-card lists.
	mux := http.NewServeMux()
	s.Register(mux)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/decks/bot", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/decks/bot: %d", rec.Code)
	}
	var rawList []map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &rawList); err != nil {
		t.Fatal(err)
	}
	if len(rawList) != 10 {
		t.Fatalf("GET /api/decks/bot returned %d items", len(rawList))
	}
	for _, item := range rawList {
		if _, hasCards := item["cards"]; hasCards {
			t.Errorf("GET /api/decks/bot leaked cards field: %v", item)
		}
		if _, hasFusions := item["fusions"]; hasFusions {
			t.Errorf("GET /api/decks/bot leaked fusions field: %v", item)
		}
	}
}
