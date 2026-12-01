package engine

import (
	"strings"
	"testing"
)

func statusOf(v View, id int) []CardStatus {
	for _, c := range v.Cards {
		if c.ID == id {
			return c.Status
		}
	}
	return nil
}

func TestCardStatusSaysWhatAffectsACard(t *testing.T) {
	g := duel(t)
	m := put(g, 1, 0, 0, -1, false)
	m.Spellbound = 2
	m.AtkMod, m.DefMod = -300, -300
	got := statusOf(g.ViewFor(1), m.ID)
	if len(got) != 2 || got[0].Label != "Spellbound: 2" || !strings.Contains(got[0].Detail, "2 more turns") || got[0].Tone != "debuff" ||
		got[1].Label != "ATK/DEF -300" || got[1].Kind != "mod" || got[1].Tone != "debuff" {
		t.Fatalf("face up: %+v", got)
	}

	m.FaceDown = true
	got = statusOf(g.ViewFor(1), m.ID)
	if len(got) != 1 || got[0].Tone != "debuff" {
		t.Fatalf("hidden from the enemy, only the spellbinding shows: %+v", got)
	}
	if len(statusOf(g.ViewFor(0), m.ID)) != 2 {
		t.Fatal("its owner still sees everything")
	}
}
