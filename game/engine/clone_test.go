package engine

import "testing"

func TestClonePreservesStateAndAliasing(t *testing.T) {
	g := absorbDuel(t)
	rel := put(g, relinquished, 0, 0, 0, false)
	zombie := put(g, 109, 1, 1, 1, false)
	g.settle()
	if g.Pending == nil {
		t.Fatal("expected pending absorb choice")
	}

	// Clone while Pending (with Options and source pointer) is active.
	pendingClone := g.Clone()
	if pendingClone.Pending == g.Pending || pendingClone.Pending.source == rel {
		t.Fatal("clone aliased Pending or Pending.source")
	}
	if pendingClone.Pending.source != pendingClone.Cards[rel.ID] {
		t.Fatal("clone Pending.source does not match cloned Cards entry")
	}
	if pendingClone.Board[Pos{0, 0}] != pendingClone.Cards[rel.ID] {
		t.Fatal("clone Board and Cards do not share cloned Card pointer")
	}

	// Mutate clone by making the absorb choice; original must still have Pending and zombie on board.
	choose(t, pendingClone, pendingClone.Pending.Options[0].Label)
	if g.Pending == nil || !zombie.OnBoard {
		t.Fatal("mutating clone affected original Pending or Board")
	}
	if pendingClone.Pending != nil || pendingClone.Cards[rel.ID].Absorbed == nil {
		t.Fatal("clone did not resolve absorb cleanly")
	}

	// Clone AFTER absorbing (so Card.Absorbed is non-nil) and verify absorbed independence.
	afterAbsorb := pendingClone.Clone()
	clonedRel := afterAbsorb.Cards[rel.ID]
	if clonedRel.Absorbed == nil || clonedRel.Absorbed == pendingClone.Cards[rel.ID].Absorbed {
		t.Fatal("clone aliased Card.Absorbed")
	}
	clonedRel.Absorbed.AtkMod += 500
	if pendingClone.Cards[rel.ID].Absorbed.AtkMod != 0 {
		t.Fatal("mutating cloned Absorbed affected source")
	}

	// Mutate clone via admin tools and turn actions; original remains untouched.
	origLP := g.Seats[1].LP
	origHandLen := len(g.Seats[0].Hand)
	origTiles := g.Tiles[Pos{0, 0}]

	if err := afterAbsorb.AdminSetLP(1, 500); err != nil {
		t.Fatalf("AdminSetLP: %v", err)
	}
	if err := afterAbsorb.AdminGive(0, 1, false, false, Pos{}); err != nil {
		t.Fatalf("AdminGive: %v", err)
	}
	afterAbsorb.Tiles[Pos{0, 0}] = TerrainCrush

	if g.Seats[1].LP != origLP {
		t.Fatalf("original LP changed: got %d want %d", g.Seats[1].LP, origLP)
	}
	if len(g.Seats[0].Hand) != origHandLen {
		t.Fatalf("original Hand changed: got %d want %d", len(g.Seats[0].Hand), origHandLen)
	}
	if g.Tiles[Pos{0, 0}] != origTiles {
		t.Fatalf("original Tiles changed: got %q want %q", g.Tiles[Pos{0, 0}], origTiles)
	}
	for i, hc := range afterAbsorb.Seats[0].Hand {
		if afterAbsorb.Cards[hc.ID] != hc {
			t.Fatalf("hand[%d] pointer does not match Cards[%d]", i, hc.ID)
		}
	}
}
