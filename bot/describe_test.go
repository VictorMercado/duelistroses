package bot

import (
	"strings"
	"testing"

	"duelistRoses/game/engine"
)

// The notes a model reads must call battles and threats correctly.
func TestDescribeAnnotatesBattlesAndThreats(t *testing.T) {
	o := cornered(engine.Pos{X: 1, Y: 0}, engine.Pos{X: -1, Y: 0})
	text := Describe(o)
	for _, want := range []string{
		"LOSE: 800 vs 1800",                  // attacking the stronger monster
		"ESCAPES the monster",                // stepping out of its reach
		"HOLDS: DEF 2000",                    // defense position stands up to it
		"in defense its DEF 2000 would hold", // the field reading says so too
		"@ME", "Y1", "E2",                    // the map
	} {
		if !strings.Contains(text, want) {
			t.Errorf("description lacks %q:\n%s", want, text)
		}
	}

	// Flip the numbers: now the attack wins and takes LP.
	o.View.Cards[0].Atk = 2500
	o.Card = func(n int) *engine.CardDef {
		return map[int]*engine.CardDef{
			10: {Num: 10, Kind: engine.KindMonster, Atk: 2500, Def: 2000},
			20: {Num: 20, Kind: engine.KindMonster, Atk: 1800, Def: 1000},
		}[n]
	}
	o.View.Seats[1].LP = 4000
	if text := Describe(o); !strings.Contains(text, "WIN: 2500 vs 1800, destroys it and they lose 700 LP (to 3300)") {
		t.Errorf("winning battle not described:\n%s", text)
	}
}

func TestSystemPromptHasTerrainTable(t *testing.T) {
	for _, want := range []string{"- dragon: strong on mountain", "by 500"} {
		if !strings.Contains(systemPrompt, want) {
			t.Errorf("system prompt lacks %q", want)
		}
	}
	if strings.Contains(systemPrompt, "{{") {
		t.Error("system prompt has an unfilled placeholder")
	}
}

// A "destroy the weakest" spell hits whichever side is weakest: the note must
// say when that is our own monster, and the leader must hear about a hit that
// leaves it nearly dead.
func TestDescribeWarnsAboutOwnGoalsAndLeaderDanger(t *testing.T) {
	o := cornered()
	cards := map[int]*engine.CardDef{
		10: {Num: 10, Kind: engine.KindMonster, Atk: 800, Def: 2000},
		20: {Num: 20, Kind: engine.KindMonster, Atk: 1800, Def: 1000},
		30: {Num: 30, Kind: engine.KindSpell, Name: "Fissure", Effect: &engine.Effect{Op: "destroyWeakest"}},
	}
	o.Card = func(n int) *engine.CardDef { return cards[n] }
	o.View.Hand = []engine.HandCardView{{ID: 5, Num: 30}}
	o.View.Seats[0].LP = 2000
	// The enemy stands next to our leader at (0,-2).
	o.View.Cards[1].X, o.View.Cards[1].Y = 1, -2
	o.Legal = append([]engine.Action{{Type: engine.ActSummon, CardIDs: []int{5}, X: -1, Y: -2}}, o.Legal...)
	text := Describe(o)
	for _, want := range []string{
		"that is YOUR OWN #1",
		"YOUR LEADER IS IN DANGER",
		"SEVERE: 1800 damage would leave you at only 200 LP",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("description lacks %q:\n%s", want, text)
		}
	}
}
