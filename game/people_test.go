package game

import (
	"path/filepath"
	"testing"

	"duelistRoses/auth"
	"duelistRoses/bot"
	"duelistRoses/content"
	"duelistRoses/db"
)

func TestHostModeratesPeople(t *testing.T) {
	database := db.OpenTemp(t)
	dir := t.TempDir()
	accounts, err := auth.New(dir, database, "http://localhost", nil)
	if err != nil {
		t.Fatal(err)
	}
	library, err := content.New(dir, database, filepath.Join(dir, "assets"), accounts)
	if err != nil {
		t.Fatal(err)
	}
	hub := NewHub(library, func(string) bot.Bot { return namedBot("bot") })
	starter := library.StarterDecks()[0]
	room, err := hub.Create("", Options{Mode: "1v1", Lobby: true, Seats: []SeatSpec{{Kind: KindHuman}, {Kind: KindHuman}}, TurnSeconds: 60}, library.StarterDecks())
	if err != nil {
		t.Fatal(err)
	}
	defer room.Shutdown("done")

	alice := NewClient(auth.User{ID: "a", Name: "Alice"}, room, nil)
	room.Join(alice, &starter, Watch{})
	bob := NewClient(auth.User{ID: "b", Name: "Bob"}, room, nil)
	room.Join(bob, &starter, Watch{})
	carol := NewClient(auth.User{ID: "c", Name: "Carol"}, room, nil)
	room.Join(carol, nil, Watch{Set: true, User: "a"})
	on(room, func() {})

	info := room.Info()
	if len(info.People) != 3 || info.People[0].Name != "Alice" || !info.People[0].Host || info.People[2].Seat != -1 {
		t.Fatalf("people = %+v", info.People)
	}

	// Only the host moderates.
	on(room, func() { room.setPermission(bob, "c", "chat", true) })
	if room.chatMuted["c"] {
		t.Fatal("a player who is not the host muted someone")
	}
	on(room, func() {
		room.setPermission(alice, "c", "chat", true)
		room.setPermission(alice, "c", "voice", true)
		room.setVoice(carol, true)
	})
	if carol.voice || !room.Info().People[2].ChatMuted || !room.Info().People[2].VoiceBanned {
		t.Fatal("Carol was not muted and kept out of voice")
	}

	// Bob is stood up, then removed, and may not come back.
	on(room, func() { room.setPermission(alice, "b", "stand", true) })
	if bob.seat != -1 || room.slots[1].UserID != "" {
		t.Fatal("Bob still holds his seat")
	}
	on(room, func() { room.setPermission(alice, "b", "kick", true) })
	again := NewClient(auth.User{ID: "b", Name: "Bob"}, room, nil)
	room.Join(again, &starter, Watch{})
	on(room, func() {})
	if !room.banned["b"] || again.closeCode != 4403 {
		t.Fatal("Bob came back after being removed")
	}

	// Handing the room over.
	on(room, func() { room.setPermission(alice, "c", "host", true) })
	if room.Info().HostID != "c" {
		t.Fatal("the room did not pass to Carol")
	}
}
