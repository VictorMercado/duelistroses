package engine

import "testing"

func TestStatsCreditWhoeverCausedIt(t *testing.T) {
	// An attacker that wins: damage and a kill for the attacker.
	g := duel(t)
	att := put(g, 2, 0, 0, 0, false) // 1600
	put(g, 1, 1, 0, 1, false)        // 1200
	must(t, g, 0, Action{Type: ActMove, CardID: att.ID, X: 0, Y: 1})
	a, d := g.Seats[0].Stats, g.Seats[1].Stats
	if a.DamageDealt != 400 || a.CardsDestroyed != 1 || a.MonstersDestroyed != 1 || a.BattlesWon != 1 || a.Attacks != 1 {
		t.Fatalf("attacker %+v", a)
	}
	if d.DamageTaken != 400 || d.CardsLost != 1 || d.DamageDealt != 0 {
		t.Fatalf("defender %+v", d)
	}

	// An attacker that loses: the defender gets the damage and the kill.
	g = duel(t)
	weak := put(g, 1, 0, 0, 0, false)
	put(g, 2, 1, 0, 1, false)
	must(t, g, 0, Action{Type: ActMove, CardID: weak.ID, X: 0, Y: 1})
	a, d = g.Seats[0].Stats, g.Seats[1].Stats
	if d.DamageDealt != 400 || d.CardsDestroyed != 1 || d.BattlesWon != 1 || a.CardsLost != 1 || a.DamageTaken != 400 || a.BattlesWon != 0 {
		t.Fatalf("attacker %+v defender %+v", a, d)
	}

	// A trap's kill belongs to the trap's owner, though it springs on the mover's turn.
	g = duel(t)
	put(g, 30, 1, 1, 0, true)
	walker := put(g, 1, 0, 0, -1, false)
	must(t, g, 0, Action{Type: ActMove, CardID: walker.ID, X: 0, Y: 0})
	if s := g.Seats[1].Stats; s.CardsDestroyed != 1 || s.TrapsSprung != 1 {
		t.Fatalf("trap owner %+v", s)
	}
	if s := g.Seats[0].Stats; s.CardsLost != 1 || s.CardsDestroyed != 0 {
		t.Fatalf("mover %+v", s)
	}
}

func TestStatsCountOnlyLifeActuallyLost(t *testing.T) {
	g := duel(t)
	att := put(g, 3, 0, 0, 2, false) // 3000 ATK
	g.Seats[1].LP = 1000
	must(t, g, 0, Action{Type: ActMove, CardID: att.ID, X: 0, Y: 3})
	s := g.Seats[0].Stats
	if s.DamageDealt != 1000 || s.BiggestHit != 1000 || s.DirectAttacks != 1 {
		t.Fatalf("overkill counts the LP that was left: %+v", s)
	}
}

func TestStatsFusionsSummonsAndSpells(t *testing.T) {
	g := duel(t)
	put(g, 1, 0, 0, 0, false)
	drake := put(g, 2, 0, 0, 1, false)
	must(t, g, 0, Action{Type: ActMove, CardID: drake.ID, X: 0, Y: 0})
	if s := g.Seats[0].Stats; s.Fusions != 1 || s.CardsLost != 0 {
		t.Fatalf("a fusion is not a loss: %+v", s)
	}

	g = duel(t, 21)
	card := g.Seats[0].Hand[0]
	must(t, g, 0, Action{Type: ActSummon, CardID: card.ID, X: 0, Y: -2})
	if s := g.Seats[0].Stats; s.Summons != 1 || s.CardsDrawn != 5 {
		t.Fatalf("summon %+v", s)
	}
	must(t, g, 0, Action{Type: ActFlip, CardID: card.ID})
	if s := g.Seats[0].Stats; s.SpellsCast != 1 || s.DamageDealt != 1000 {
		t.Fatalf("burn %+v", s)
	}
	if s := g.Seats[1].Stats; s.DamageTaken != 1000 {
		t.Fatalf("burned %+v", s)
	}
}

func TestStatsAdd(t *testing.T) {
	total := Stats{DamageDealt: 100, BiggestHit: 900}
	total.Add(Stats{DamageDealt: 50, BiggestHit: 300, Fusions: 2})
	if total.DamageDealt != 150 || total.BiggestHit != 900 || total.Fusions != 2 {
		t.Fatalf("%+v", total)
	}
}

// A direct attack lands on the leader's square, as a battle lands on the
// defender's: the leader's terrain counts, not the one the attacker stands on.
func TestDirectAttackUsesTheLeadersTerrain(t *testing.T) {
	g := duel(t)
	att := put(g, 3, 0, 0, 2, false) // Titan, rock: weak on toon, strong on wasteland
	leader := g.Seats[1].Leader
	g.Tiles[att.Pos] = TerrainToon
	g.Tiles[leader] = TerrainNormal
	must(t, g, 0, Action{Type: ActMove, CardID: att.ID, X: leader.X, Y: leader.Y})
	if s := g.Seats[0].Stats; s.DamageDealt != 3000 {
		t.Fatalf("from toon onto normal ground: %d damage, want 3000", s.DamageDealt)
	}

	g = duel(t)
	att = put(g, 3, 0, 0, 2, false)
	leader = g.Seats[1].Leader
	g.Tiles[att.Pos] = TerrainNormal
	g.Tiles[leader] = TerrainWasteland
	must(t, g, 0, Action{Type: ActMove, CardID: att.ID, X: leader.X, Y: leader.Y})
	if s := g.Seats[0].Stats; s.DamageDealt != 3000+TerrainSwing {
		t.Fatalf("onto the leader's wasteland: %d damage, want %d", s.DamageDealt, 3000+TerrainSwing)
	}
}

// A fusion lands face down, and only its owner is told what it became.
func TestFusionLandsFaceDown(t *testing.T) {
	g := duel(t)
	put(g, 1, 0, 0, 0, false)
	drake := put(g, 2, 0, 0, 1, false)
	must(t, g, 0, Action{Type: ActMove, CardID: drake.ID, X: 0, Y: 0})
	fused := g.Board[Pos{0, 0}]
	if fused == nil || fused.Def.Num == 1 || fused.Def.Num == 2 {
		t.Fatalf("no fusion: %+v", fused)
	}
	if !fused.FaceDown {
		t.Fatal("a fusion should land face down")
	}
	var ev *Event
	for i := range g.events {
		if g.events[i].Type == "fusion" {
			ev = &g.events[i]
		}
	}
	if ev == nil {
		t.Fatal("no fusion event")
	}
	if ev.ForViewer(0).Num == nil || ev.ForViewer(-2).Num == nil {
		t.Fatal("the owner (and an administrator) should see what it became")
	}
	if ev.ForViewer(1).Num != nil {
		t.Fatal("an opponent should not see what a face-down fusion became")
	}
}
