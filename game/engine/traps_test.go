package engine

import "testing"

func init() {
	cat[35] = &CardDef{Num: 35, Name: "Force", Kind: KindTrap, Effect: &Effect{Op: "trapMirrorForce", Trigger: "attack", Range: "full"}}
	cat[36] = &CardDef{Num: 36, Name: "Mirror Wall", Kind: KindTrap, Effect: &Effect{Op: "trapWeaken", Trigger: "attack", Range: "full", Permanent: true}}
}

// Walking onto an attack trap is an attack on it: the trap answers it.
func TestSteppingOntoAttackTraps(t *testing.T) {
	// Negate Attack: the walker stays where it was, face up, and the trap is used up.
	g := duel(t)
	trap := put(g, 32, 1, 0, 2, true)
	att := put(g, 3, 0, 0, 1, true)
	must(t, g, 0, Action{Type: ActMove, CardID: att.ID, X: 0, Y: 2})
	if att.Pos != (Pos{0, 1}) || !att.OnBoard || att.FaceDown || !att.Acted {
		t.Fatalf("the walker should be stopped face up where it was: at %v, face down %v", att.Pos, att.FaceDown)
	}
	if trap.OnBoard {
		t.Fatal("Negate Attack is used up")
	}

	// Mirror Force: every enemy monster in attack position goes, face down or
	// not; defending monsters and the trap owner's own stay.
	g = duel(t)
	put(g, 35, 1, 0, 2, true)
	att = put(g, 3, 0, 0, 1, true) // face down: flipped up by attacking
	upAttack := put(g, 1, 0, 2, 0, false)
	downAttack := put(g, 1, 0, -2, 0, true)
	defending := put(g, 2, 0, 1, -1, false)
	defending.Defense = true
	own := put(g, 1, 1, 2, 2, false)
	must(t, g, 0, Action{Type: ActMove, CardID: att.ID, X: 0, Y: 2})
	if att.OnBoard || upAttack.OnBoard || downAttack.OnBoard {
		t.Fatal("Mirror Force destroys every enemy monster in attack position, face down too")
	}
	if !defending.OnBoard || !own.OnBoard {
		t.Fatal("Mirror Force spares defending monsters and the trap owner's own")
	}

	// Mirror Wall: the walker is halved, then tramples the wall and moves on.
	g = duel(t)
	wall := put(g, 36, 1, 0, 2, true)
	att = put(g, 3, 0, 0, 1, false)
	must(t, g, 0, Action{Type: ActMove, CardID: att.ID, X: 0, Y: 2})
	if g.here(att) != 1500 || att.Pos != (Pos{0, 2}) || wall.OnBoard {
		t.Fatalf("ATK %d at %v, wall on board %v", g.here(att), att.Pos, wall.OnBoard)
	}
}

// Mirror Wall stays face up and halves every attacker after it went off.
func TestPermanentMirrorWall(t *testing.T) {
	g := duel(t)
	wall := put(g, 36, 1, 3, 3, true)
	first := put(g, 3, 0, 0, 2, false)
	second := put(g, 2, 0, -1, 3, false)
	g.TakeEvents()
	must(t, g, 0, Action{Type: ActMove, CardID: first.ID, X: 0, Y: 3})
	if !wall.OnBoard || wall.FaceDown || g.Seats[1].LP != 4000-1500 {
		t.Fatalf("wall on board %v face down %v, LP %d", wall.OnBoard, wall.FaceDown, g.Seats[1].LP)
	}
	var weakenAmt int
	for _, ev := range g.TakeEvents() {
		if ev.Type == "weaken" && ev.CardID == first.ID {
			weakenAmt = ev.Amount
		}
	}
	if weakenAmt != 1500 {
		t.Fatalf("expected Mirror Wall weaken event of 1500, got %d", weakenAmt)
	}
	must(t, g, 0, Action{Type: ActMove, CardID: second.ID, X: 0, Y: 3})
	if !wall.OnBoard || g.Seats[1].LP != 4000-1500-800 {
		t.Fatalf("the wall should halve the second attacker too: LP %d", g.Seats[1].LP)
	}
}

// Attack traps go off in the order they were set until one stops the attack.
// Attacking any spell or trap is an attack: Mirror Force set elsewhere goes
// off, and the attacked card survives.
func TestAttackOnSpellSpringsMirrorForce(t *testing.T) {
	for _, target := range []int{20, 32} { // a spell, then a trap
		g := duel(t)
		force := put(g, 35, 1, 3, 3, true)
		guarded := put(g, target, 1, 0, 2, true)
		att := put(g, 3, 0, 0, 1, false)
		must(t, g, 0, Action{Type: ActMove, CardID: att.ID, X: 0, Y: 2})
		if att.OnBoard || force.OnBoard {
			t.Fatalf("card %d: Mirror Force should destroy the attacker and be used up", target)
		}
		if target == 20 && !guarded.OnBoard {
			t.Fatal("the attacked spell survives: the attack never landed")
		}
	}
}

func TestAttackTrapsInOrder(t *testing.T) {
	g := duel(t)
	wall := put(g, 36, 1, 3, 3, true)
	negate := put(g, 32, 1, -3, 3, true)
	att := put(g, 3, 0, 0, 2, false)
	must(t, g, 0, Action{Type: ActMove, CardID: att.ID, X: 0, Y: 3})
	if g.Seats[1].LP != 4000 || negate.OnBoard {
		t.Fatalf("Negate Attack should still stop the attack after the wall: LP %d", g.Seats[1].LP)
	}
	if !wall.OnBoard || g.here(att) != 1500 {
		t.Fatalf("the wall went off first: on board %v, ATK %d", wall.OnBoard, g.here(att))
	}
}

// A trap whose zone covers the attacked monster goes off before the battle,
// while the attacker is still outside the zone: the defender survives.
func TestZoneTrapStopsAttackBeforeBattle(t *testing.T) {
	// Trap Hole destroys the attacker before it lands the blow.
	g := duel(t)
	pit := put(g, 30, 1, 0, 4, true)
	def := put(g, 1, 1, 0, 3, false)
	att := put(g, 2, 0, 0, 2, false) // two steps from the trap: outside its zone
	must(t, g, 0, Action{Type: ActMove, CardID: att.ID, X: 0, Y: 3})
	if att.OnBoard || !def.OnBoard || pit.OnBoard {
		t.Fatalf("the pit should take the attacker first: attacker %v, defender %v, pit %v", att.OnBoard, def.OnBoard, pit.OnBoard)
	}

	// Spellbinding Circle binds the attacker before it lands the blow.
	g = duel(t)
	put(g, 31, 1, 0, 4, true)
	def = put(g, 1, 1, 0, 3, false)
	att = put(g, 2, 0, 0, 2, false)
	must(t, g, 0, Action{Type: ActMove, CardID: att.ID, X: 0, Y: 3})
	if !def.OnBoard || att.Pos != (Pos{0, 2}) || !g.bound(att) {
		t.Fatalf("the circle should bind the attacker first: defender %v, attacker at %v", def.OnBoard, att.Pos)
	}
}
