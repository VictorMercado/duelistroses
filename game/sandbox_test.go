package game

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"duelistRoses/auth"
	"duelistRoses/bot"
	"duelistRoses/content"
	"duelistRoses/db"
	"duelistRoses/game/engine"
)

// on runs f on the room's goroutine and waits for it.
func on(r *Room, f func()) {
	done := make(chan struct{})
	r.post(func() { f(); close(done) })
	<-done
}

// drain empties a client's queue, returning the last welcome and state.
func drain(t *testing.T, c *Client) (you *Identity, state *engine.View) {
	t.Helper()
	for {
		select {
		case b := <-c.out:
			var m Outgoing
			if err := json.Unmarshal(b, &m); err != nil {
				t.Fatal(err)
			}
			if m.T == "error" {
				t.Fatalf("server error: %s", m.Message)
			}
			if m.You != nil {
				you = m.You
			}
			if m.State != nil {
				state = m.State
			}
		default:
			return
		}
	}
}

func TestSandbox(t *testing.T) {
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
	room, err := hub.Create("", Options{Sandbox: true, Mode: "2v2", TurnSeconds: 60}, library.StarterDecks())
	if err != nil {
		t.Fatal(err)
	}
	defer room.Shutdown("done")

	// Nobody but an administrator gets in.
	outsider := NewClient(auth.User{ID: "u", Name: "Player"}, room, nil)
	starter := library.StarterDecks()[0]
	room.Join(outsider, &starter, Watch{})
	on(room, func() {})
	if outsider.closeCode != 4403 {
		t.Fatalf("a player who is not an administrator joined a sandbox (code %d)", outsider.closeCode)
	}

	admin := NewClient(auth.User{ID: "a", Name: "Admin", Admin: true}, room, nil)
	room.Join(admin, &starter, Watch{})
	on(room, func() {})
	you, state := drain(t, admin)
	if room.game == nil || len(room.slots) != 2 || room.slots[1].Kind != KindPuppet || room.opts.TurnSeconds != 0 {
		t.Fatal("the sandbox did not start a private 1v1 against a puppet")
	}
	if you == nil || you.Sandbox == nil || !you.Sandbox.Follow || !you.Sandbox.Unlimited || state == nil || state.Reveal == nil {
		t.Fatalf("the sandbox controls or full view are missing: %+v", you)
	}

	// Ending the turn hands the administrator the other seat.
	on(room, func() { room.act(admin.seat, engine.Action{Type: engine.ActEndTurn}, admin, 1) })
	if you, _ := drain(t, admin); admin.seat != 1 || you == nil || you.Seat != 1 {
		t.Fatalf("the controls did not follow the turn: seat %d", admin.seat)
	}
	// A card given now goes to the puppet's hand.
	hand := 0
	on(room, func() { hand = len(room.game.Seats[1].Hand) })
	on(room, func() { room.adminTool(admin, incoming{T: "admin", Op: "give", Num: starter.Cards[0]}) })
	on(room, func() {
		if len(room.game.Seats[1].Hand) != hand+1 {
			t.Error("the card did not go to the controlled seat")
		}
	})
	// Switching by hand sticks until the turn moves on.
	on(room, func() { room.adminTool(admin, incoming{T: "admin", Op: "control", Seat: 0}) })
	if admin.seat != 0 {
		t.Error("switching seats by hand did not work")
	}
	on(room, func() { room.adminTool(admin, incoming{T: "admin", Op: "unlimited", On: false}) })
	on(room, func() {
		if room.game.Unlimited || room.unlimited {
			t.Error("free play did not turn off")
		}
		if room.timer != nil {
			t.Error("a sandbox runs a clock")
		}
	})
	drain(t, admin)

	// A map the board's size is laid under the duel as it stands.
	same := library.RandomMap("a", 7)
	if same == nil {
		t.Fatal("no 7×7 preset map to test with")
	}
	var before *engine.Game
	on(room, func() { before = room.game })
	on(room, func() { room.adminTool(admin, incoming{T: "admin", Op: "map", Map: same.ID}) })
	on(room, func() {
		if room.game != before {
			t.Error("a map the same size dealt a new duel")
		}
		if want := same.TileMap(); room.game.Tiles[engine.Pos{X: 0, Y: 0}] != want[engine.Pos{X: 0, Y: 0}] || room.opts.Map == nil || room.opts.Map.ID != same.ID {
			t.Error("the terrain did not change to the chosen map")
		}
	})
	drain(t, admin)
	// A freshly generated one, the same way.
	on(room, func() { room.adminTool(admin, incoming{T: "admin", Op: "map"}) })
	on(room, func() {
		if room.game != before || room.opts.Map != nil {
			t.Error("a generated map did not replace the terrain in place")
		}
	})
	// Another size deals a new duel on it.
	if other := library.RandomMap("a", 9); other != nil {
		on(room, func() { room.adminTool(admin, incoming{T: "admin", Op: "map", Map: other.ID}) })
		on(room, func() {
			if room.game == before || room.game.Cfg.Size != 9 {
				t.Error("a map of another size did not deal a new duel on it")
			}
		})
	}
	drain(t, admin)
}

func drainAll(t *testing.T, c *Client) []Outgoing {
	t.Helper()
	var msgs []Outgoing
	for {
		select {
		case b := <-c.out:
			var m Outgoing
			if err := json.Unmarshal(b, &m); err != nil {
				t.Fatal(err)
			}
			if m.T == "error" {
				t.Fatalf("server error: %s", m.Message)
			}
			msgs = append(msgs, m)
		default:
			return msgs
		}
	}
}

func TestSandboxTimelinePinRewindAndReplay(t *testing.T) {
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
	room, err := hub.Create("", Options{Sandbox: true, Mode: "2v2", TurnSeconds: 60}, library.StarterDecks())
	if err != nil {
		t.Fatal(err)
	}
	defer room.Shutdown("done")

	starter := library.StarterDecks()[0]
	admin := NewClient(auth.User{ID: "a", Name: "Admin", Admin: true}, room, nil)
	room.Join(admin, &starter, Watch{})
	on(room, func() {})
	msgs := drainAll(t, admin)
	var latestSandbox *SandboxInfo
	for _, m := range msgs {
		if m.You != nil && m.You.Sandbox != nil {
			latestSandbox = m.You.Sandbox
		}
		if m.Sandbox != nil {
			latestSandbox = m.Sandbox
		}
	}
	if latestSandbox == nil || latestSandbox.History == nil || len(latestSandbox.History.Steps) != 1 {
		t.Fatalf("expected step 0 in initial sandbox state, got %+v", latestSandbox)
	}
	if latestSandbox.History.Cursor != 0 || latestSandbox.History.Pin != -1 {
		t.Fatalf("unexpected initial cursor/pin: %+v", latestSandbox.History)
	}

	// Set up a specific board state: place a card on the board and set LP to 3000.
	on(room, func() {
		room.adminTool(admin, incoming{T: "admin", Op: "give", Num: starter.Cards[0], Field: true, Up: true, X: 0, Y: 0})
		room.adminTool(admin, incoming{T: "admin", Op: "lp", Num: 3000})
	})
	msgs = drainAll(t, admin)
	latestSandbox = nil
	for _, m := range msgs {
		if m.Sandbox != nil {
			latestSandbox = m.Sandbox
		}
	}
	if latestSandbox == nil || latestSandbox.History == nil || latestSandbox.History.Cursor != 2 {
		t.Fatalf("expected cursor at step 2, got %+v", latestSandbox)
	}
	pinStep := latestSandbox.History.Cursor

	// Pin step 2 as the starting situation.
	on(room, func() { room.adminTool(admin, incoming{T: "admin", Op: "pin", Num: pinStep}) })
	msgs = drainAll(t, admin)
	latestSandbox = nil
	for _, m := range msgs {
		if m.Sandbox != nil {
			latestSandbox = m.Sandbox
		}
	}
	if latestSandbox == nil || latestSandbox.History.Pin != pinStep {
		t.Fatalf("expected pin=%d, got %+v", pinStep, latestSandbox)
	}

	// Snapshot expected board/LP at pin, then run actions that change turn and finish the duel.
	var pinnedLP, pinnedCards int
	on(room, func() {
		pinnedLP = room.game.Seats[0].LP
		pinnedCards = len(room.game.Board)
		room.act(admin.seat, engine.Action{Type: engine.ActEndTurn}, admin, 10)
		room.act(admin.seat, engine.Action{Type: engine.ActConcede}, admin, 11)
	})
	drainAll(t, admin)
	on(room, func() {
		if room.game.Phase != engine.PhaseFinished {
			t.Fatalf("expected PhaseFinished after concede, got %v", room.game.Phase)
		}
	})

	// Rewind back to the pinned step even from PhaseFinished!
	on(room, func() { room.adminTool(admin, incoming{T: "admin", Op: "rewind", Num: pinStep, ID: 99}) })
	msgs = drainAll(t, admin)
	var gotCut bool
	for _, m := range msgs {
		if m.T == "state" && m.Cut {
			gotCut = true
		}
		if m.Sandbox != nil {
			latestSandbox = m.Sandbox
		}
	}
	if !gotCut {
		t.Fatal("expected rewind state message to carry Cut=true")
	}
	if latestSandbox.History.Cursor != pinStep || latestSandbox.History.Pin != pinStep {
		t.Fatalf("expected cursor=%d and pin=%d after rewind, got %+v", pinStep, pinStep, latestSandbox.History)
	}
	on(room, func() {
		if room.game.Phase != engine.PhasePlaying {
			t.Fatalf("expected PhasePlaying after rewind, got %v", room.game.Phase)
		}
		if room.game.Seats[0].LP != pinnedLP || len(room.game.Board) != pinnedCards {
			t.Fatalf("board/LP mismatch after rewind: LP=%d (want %d), board=%d (want %d)",
				room.game.Seats[0].LP, pinnedLP, len(room.game.Board), pinnedCards)
		}
		if admin.seat != 0 {
			t.Fatalf("expected followActor to restore seat 0, got %d", admin.seat)
		}
	})

	// Taking a new action after rewind truncates the old future branch while keeping the pin.
	on(room, func() {
		room.adminTool(admin, incoming{T: "admin", Op: "lp", Num: 1200})
		room.adminTool(admin, incoming{T: "admin", Op: "replay", ID: 100})
	})
	msgs = drainAll(t, admin)
	var replayMsg *SandboxReplay
	for _, m := range msgs {
		if m.Sandbox != nil {
			latestSandbox = m.Sandbox
		}
		if m.T == "sandboxReplay" {
			replayMsg = m.Replay
		}
	}
	if len(latestSandbox.History.Steps) != 4 || latestSandbox.History.Cursor != 3 || latestSandbox.History.Pin != pinStep {
		t.Fatalf("expected 4 steps with cursor=3 and pin=%d after branching, got %+v", pinStep, latestSandbox.History)
	}
	if replayMsg == nil || len(replayMsg.Frames) != 4 {
		t.Fatalf("expected sandboxReplay with 4 frames, got %+v", replayMsg)
	}
	if replayMsg.Frames[pinStep].State.Seats[0].LP != 3000 || replayMsg.Frames[3].State.Seats[0].LP != 1200 {
		t.Fatalf("unexpected LP in replay frames: step %d LP=%d, step 3 LP=%d",
			pinStep, replayMsg.Frames[pinStep].State.Seats[0].LP, replayMsg.Frames[3].State.Seats[0].LP)
	}
}


func TestEndBotsDuel(t *testing.T) {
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
	room, err := hub.Create("", Options{Mode: "1v1", Seats: []SeatSpec{{Kind: KindBot}, {Kind: KindBot}}, HostID: "host"}, library.StarterDecks())
	if err != nil {
		t.Fatal(err)
	}
	stranger := NewClient(auth.User{ID: "x", Name: "Stranger"}, room, nil)
	host := NewClient(auth.User{ID: "host", Name: "Host"}, room, nil)
	for _, c := range []*Client{stranger, host} {
		room.Join(c, nil, Watch{Set: true, Seat: -1, All: true})
	}
	on(room, func() {})
	on(room, func() { room.endBotsDuel(stranger) })
	if hub.Get(room.ID) == nil {
		t.Fatal("someone who did not start the duel ended it")
	}
	on(room, func() { room.endBotsDuel(host) })
	<-room.done
	if hub.Get(room.ID) != nil || stranger.closeCode != 4410 {
		t.Errorf("the duel did not end for everyone (code %d)", stranger.closeCode)
	}
}
