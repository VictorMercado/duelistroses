package bot

import (
	"context"
	"testing"

	"duelistRoses/game/engine"
)

func emptyTiles(size int) []string {
	t := make([]string, size*size)
	for i := range t {
		t[i] = engine.TerrainNormal
	}
	return t
}

func TestBotPrefersStrongHandFusionOverSingleSummon(t *testing.T) {
	cards := map[int]*engine.CardDef{
		1: {Num: 1, Name: "Thunder Kid", Kind: engine.KindMonster, Type: "thunder", Atk: 1300, Def: 1200, Level: 4},
		2: {Num: 2, Name: "Baby Dragon", Kind: engine.KindMonster, Type: "dragon", Atk: 1200, Def: 700, Level: 3},
		3: {Num: 3, Name: "Twin-Headed Thunder Dragon", Kind: engine.KindMonster, Type: "thunder", Atk: 2800, Def: 2100, Level: 7},
	}
	fuse := func(a, b *engine.CardDef) *engine.CardDef {
		if (a.Num == 1 && b.Num == 2) || (a.Num == 2 && b.Num == 1) {
			return cards[3]
		}
		return nil
	}
	obs := Observation{
		Seat: 0,
		View: engine.View{
			Size:  7,
			Tiles: emptyTiles(7),
			Seats: []engine.SeatView{
				{Index: 0, Team: 0, Alive: true, LP: 4000, LeaderX: 0, LeaderY: -3, PlaysLeft: 1, Stars: 4},
				{Index: 1, Team: 1, Alive: true, LP: 4000, LeaderX: 0, LeaderY: 3},
			},
			Hand: []engine.HandCardView{{ID: 10, Num: 1}, {ID: 11, Num: 2}},
		},
		Legal: []engine.Action{
			{Type: engine.ActSummon, CardIDs: []int{10}, X: 0, Y: -2},
			{Type: engine.ActSummon, CardIDs: []int{11}, X: 0, Y: -2},
			{Type: engine.ActSummon, CardIDs: []int{10, 11}, X: 0, Y: -2},
			{Type: engine.ActEndTurn},
		},
		Card: func(n int) *engine.CardDef { return cards[n] },
		Fuse: fuse,
	}
	for _, s := range []Style{Balanced, Aggressive, Builder, Defensive} {
		got := obs.Legal[Heuristic{Style: s}.Choose(context.Background(), obs).Index]
		if got.Type != engine.ActSummon || len(got.CardIDs) != 2 {
			t.Errorf("%s bot should hand-fuse Twin-Headed Thunder Dragon, chose %+v", s, got)
		}
	}
}

func TestBotRejectsDowngradeBoardFusion(t *testing.T) {
	cards := map[int]*engine.CardDef{
		1: {Num: 1, Name: "Blue-Eyes", Kind: engine.KindMonster, Atk: 3000, Def: 2500, Level: 8},
		2: {Num: 2, Name: "Fodder", Kind: engine.KindMonster, Atk: 1200, Def: 1000, Level: 4},
		3: {Num: 3, Name: "Weak Fusion", Kind: engine.KindMonster, Atk: 1600, Def: 1400, Level: 5},
	}
	fuse := func(a, b *engine.CardDef) *engine.CardDef {
		if (a.Num == 1 && b.Num == 2) || (a.Num == 2 && b.Num == 1) {
			return cards[3]
		}
		return nil
	}
	obs := Observation{
		Seat: 0,
		View: engine.View{
			Size:  7,
			Tiles: emptyTiles(7),
			Seats: []engine.SeatView{
				{Index: 0, Team: 0, Alive: true, LP: 4000, LeaderX: 0, LeaderY: -3, PlaysLeft: 1, Stars: 4},
				{Index: 1, Team: 1, Alive: true, LP: 4000, LeaderX: 0, LeaderY: 3},
			},
			Hand: []engine.HandCardView{{ID: 11, Num: 2}},
			Cards: []engine.CardView{
				{ID: 1, Num: 1, Owner: 0, X: 0, Y: -2, Atk: 3000, Def: 2500},
			},
		},
		Legal: []engine.Action{
			{Type: engine.ActSummon, CardIDs: []int{11}, X: 0, Y: -2}, // downgrade fusion onto Blue-Eyes
			{Type: engine.ActSummon, CardIDs: []int{11}, X: 1, Y: -2}, // normal summon next to it
			{Type: engine.ActEndTurn},
		},
		Card: func(n int) *engine.CardDef { return cards[n] },
		Fuse: fuse,
	}
	got := obs.Legal[Heuristic{}.Choose(context.Background(), obs).Index]
	if got.X == 0 && got.Y == -2 {
		t.Fatalf("bot should never fuse a 3000 ATK monster down into a 1600 ATK fusion, chose %+v", got)
	}
}

func TestBotEquipsBeforeAttackingToEnableKill(t *testing.T) {
	cards := map[int]*engine.CardDef{
		1: {Num: 1, Name: "Fighter", Kind: engine.KindMonster, Type: "warrior", Atk: 1500, Def: 1200, Level: 4},
		2: {Num: 2, Name: "Sword", Kind: engine.KindSpell, Effect: &engine.Effect{Op: "equip", Amount: 500}},
		3: {Num: 3, Name: "Enemy Boss", Kind: engine.KindMonster, Atk: 1800, Def: 1000, Level: 5},
	}
	obs := Observation{
		Seat: 0,
		View: engine.View{
			Size:  5,
			Tiles: emptyTiles(5),
			Seats: []engine.SeatView{
				{Index: 0, Team: 0, Alive: true, LP: 4000, LeaderX: 0, LeaderY: -2, PlaysLeft: 1, Stars: 4},
				{Index: 1, Team: 1, Alive: true, LP: 4000, LeaderX: 0, LeaderY: 2},
			},
			Hand: []engine.HandCardView{{ID: 10, Num: 2}},
			Cards: []engine.CardView{
				{ID: 1, Num: 1, Owner: 0, X: 0, Y: -1, Atk: 1500, Def: 1200},
				{ID: 2, Num: 3, Owner: 1, X: 0, Y: 0, Atk: 1800, Def: 1000},
			},
		},
		Legal: []engine.Action{
			{Type: engine.ActSummon, CardIDs: []int{10}, X: 0, Y: -1}, // equip Fighter -> 2000 ATK!
			{Type: engine.ActMove, CardID: 1, X: -1, Y: -1},          // flee
			{Type: engine.ActPosition, CardID: 1, Defense: true},     // brace
			{Type: engine.ActEndTurn},
		},
		Card: func(n int) *engine.CardDef { return cards[n] },
	}
	got := obs.Legal[Heuristic{}.Choose(context.Background(), obs).Index]
	if got.Type != engine.ActSummon || got.X != 0 || got.Y != -1 {
		t.Fatalf("bot should equip its monster to beat the 1800 ATK enemy instead of fleeing, chose %+v", got)
	}
}

func TestBotFindsLethalBattleDamage(t *testing.T) {
	cards := map[int]*engine.CardDef{
		1: {Num: 1, Name: "Blue-Eyes", Kind: engine.KindMonster, Atk: 3000, Def: 2500},
		2: {Num: 2, Name: "Weakling", Kind: engine.KindMonster, Atk: 1000, Def: 1000},
	}
	obs := Observation{
		Seat: 0,
		View: engine.View{
			Size:  5,
			Tiles: emptyTiles(5),
			Seats: []engine.SeatView{
				{Index: 0, Team: 0, Alive: true, LP: 4000, LeaderX: 0, LeaderY: -2},
				{Index: 1, Team: 1, Alive: true, LP: 1500, LeaderX: 0, LeaderY: 2},
			},
			Cards: []engine.CardView{
				{ID: 1, Num: 1, Owner: 0, X: 0, Y: 0, Atk: 3000, Def: 2500},
				{ID: 2, Num: 2, Owner: 1, X: 1, Y: 0, Atk: 1000, Def: 1000},
			},
		},
		Legal: []engine.Action{
			{Type: engine.ActMove, CardID: 1, X: 0, Y: 1}, // step toward leader
			{Type: engine.ActMove, CardID: 1, X: 1, Y: 0}, // 3000 vs 1000 = 2000 dmg >= 1500 LP!
			{Type: engine.ActEndTurn},
		},
		Card: func(n int) *engine.CardDef { return cards[n] },
	}
	got := obs.Legal[Heuristic{}.Choose(context.Background(), obs).Index]
	if got.Type != engine.ActMove || got.X != 1 || got.Y != 0 {
		t.Fatalf("bot missed lethal battle damage, chose %+v", got)
	}
}

func TestBotAvoidsCrushSuicideOnAttack(t *testing.T) {
	cards := map[int]*engine.CardDef{
		1: {Num: 1, Name: "Blue-Eyes", Kind: engine.KindMonster, Type: "dragon", Atk: 3000, Def: 2500},
		2: {Num: 2, Name: "Bait", Kind: engine.KindMonster, Type: "warrior", Atk: 500, Def: 500},
	}
	tiles := emptyTiles(5)
	// Put Crush at (1, 0) -> index (0+2)*5 + (1+2) = 13.
	tiles[2*5+3] = engine.TerrainCrush
	obs := Observation{
		Seat: 0,
		View: engine.View{
			Size:  5,
			Tiles: tiles,
			Seats: []engine.SeatView{
				{Index: 0, Team: 0, Alive: true, LP: 4000, LeaderX: 0, LeaderY: -2},
				{Index: 1, Team: 1, Alive: true, LP: 4000, LeaderX: 0, LeaderY: 2},
			},
			Cards: []engine.CardView{
				{ID: 1, Num: 1, Owner: 0, X: 0, Y: 0, Atk: 3000, Def: 2500},
				{ID: 2, Num: 2, Owner: 1, X: 1, Y: 0, Atk: 500, Def: 500, Defense: true},
			},
		},
		Legal: []engine.Action{
			{Type: engine.ActMove, CardID: 1, X: 1, Y: 0}, // wins then immediately crushed!
			{Type: engine.ActMove, CardID: 1, X: 0, Y: 1}, // safe advance toward enemy leader
			{Type: engine.ActEndTurn},
		},
		Card: func(n int) *engine.CardDef { return cards[n] },
	}
	got := obs.Legal[Heuristic{}.Choose(context.Background(), obs).Index]
	if got.X == 1 && got.Y == 0 {
		t.Fatalf("bot should not suicide a 3000 ATK monster onto Crush terrain for 500 ATK bait, chose %+v", got)
	}
}

func TestBotUsesPowerBasedDarkHole(t *testing.T) {
	cards := map[int]*engine.CardDef{
		1:  {Num: 1, Name: "Weakling", Kind: engine.KindMonster, Atk: 800, Def: 800},
		2:  {Num: 2, Name: "Enemy Dragon", Kind: engine.KindMonster, Atk: 3000, Def: 2500},
		10: {Num: 10, Name: "Dark Hole", Kind: engine.KindSpell, Effect: &engine.Effect{Op: "destroyAll"}},
	}
	obs := Observation{
		Seat: 0,
		View: engine.View{
			Size:  5,
			Tiles: emptyTiles(5),
			Seats: []engine.SeatView{
				{Index: 0, Team: 0, Alive: true, LP: 4000, LeaderX: 0, LeaderY: -2},
				{Index: 1, Team: 1, Alive: true, LP: 4000, LeaderX: 0, LeaderY: 2},
			},
			Cards: []engine.CardView{
				{ID: 1, Num: 1, Owner: 0, X: -1, Y: -1, Atk: 800, Def: 800},
				{ID: 2, Num: 2, Owner: 1, X: 0, Y: 0, Atk: 3000, Def: 2500},
				{ID: 3, Num: 10, Owner: 0, X: 1, Y: -2, FaceDown: true},
			},
		},
		Legal: []engine.Action{
			{Type: engine.ActFlip, CardID: 3},
			{Type: engine.ActEndTurn},
		},
		Card: func(n int) *engine.CardDef { return cards[n] },
	}
	got := obs.Legal[Heuristic{}.Choose(context.Background(), obs).Index]
	if got.Type != engine.ActFlip {
		t.Fatalf("bot should cast Dark Hole to wipe a 3000 ATK enemy when it only loses an 800 ATK monster, chose %+v", got)
	}
}

func TestBotPrioritizesKillingStrongerEnemyThreat(t *testing.T) {
	cards := map[int]*engine.CardDef{
		1: {Num: 1, Name: "Boss", Kind: engine.KindMonster, Atk: 2500, Def: 2000},
		2: {Num: 2, Name: "Enemy Boss", Kind: engine.KindMonster, Atk: 2200, Def: 1500},
		3: {Num: 3, Name: "Enemy Weak", Kind: engine.KindMonster, Atk: 1200, Def: 1000},
	}
	obs := Observation{
		Seat: 0,
		View: engine.View{
			Size:  5,
			Tiles: emptyTiles(5),
			Seats: []engine.SeatView{
				{Index: 0, Team: 0, Alive: true, LP: 4000, LeaderX: 0, LeaderY: -2},
				{Index: 1, Team: 1, Alive: true, LP: 4000, LeaderX: 0, LeaderY: 2},
			},
			Cards: []engine.CardView{
				{ID: 1, Num: 1, Owner: 0, X: 0, Y: 0, Atk: 2500, Def: 2000},
				{ID: 2, Num: 2, Owner: 1, X: -1, Y: 0, Atk: 2200, Def: 1500},
				{ID: 3, Num: 3, Owner: 1, X: 1, Y: 0, Atk: 1200, Def: 1000, Defense: true},
			},
		},
		Legal: []engine.Action{
			{Type: engine.ActMove, CardID: 1, X: 1, Y: 0},  // weak defense wall
			{Type: engine.ActMove, CardID: 1, X: -1, Y: 0}, // 2200 ATK enemy boss
			{Type: engine.ActEndTurn},
		},
		Card: func(n int) *engine.CardDef { return cards[n] },
	}
	got := obs.Legal[Heuristic{}.Choose(context.Background(), obs).Index]
	if got.X != -1 || got.Y != 0 {
		t.Fatalf("bot should kill the 2200 ATK enemy boss instead of overkilling a weak wall, chose %+v", got)
	}
}
