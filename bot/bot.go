// Package bot holds the computer players. A bot never touches the game: it is
// shown exactly what a human in its seat would see (the same redacted view)
// together with the list of legal actions, and answers with the index of the
// one it picks. It cannot cheat and it cannot make an illegal move.
package bot

import (
	"context"

	"duelistRoses/game/engine"
)

type Observation struct {
	Seat  int
	View  engine.View
	Legal []engine.Action
	// Card looks a card number up in the catalog the game is using.
	Card func(num int) *engine.CardDef
	// Fuse, when set, says what two monsters fuse into (nil: no recipe), so
	// a model can be told what a combination makes.
	Fuse func(a, b *engine.CardDef) *engine.CardDef
}

// Decision is the chosen action and, optionally, something to say about it.
type Decision struct {
	Index   int
	Comment string
	// Thought is how the bot reached the decision, shown to administrators
	// only: it can mention the bot's hand and plans.
	Thought string
}

type Bot interface {
	Name() string
	// Choose must return an index into o.Legal. It should respect ctx, which
	// is cancelled when the room stops waiting.
	Choose(ctx context.Context, o Observation) Decision
}

// --- shared helpers for reading a view ------------------------------------

type board struct {
	o           Observation
	half        int
	me          engine.SeatView
	cards       map[engine.Pos]engine.CardView
	byID        map[int]engine.CardView
	hand        map[int]int // card id -> number
	distLeader  []int       // walking distance to nearest enemy leader, avoiding Labyrinth
	distMonster []int       // walking distance for monsters, also avoiding friendly leaders
	distNoCrush []int       // walking distance for 1500+ non-immortal monsters, also avoiding Crush
}

func read(o Observation) board {
	b := board{o: o, half: o.View.Size / 2, cards: map[engine.Pos]engine.CardView{}, byID: map[int]engine.CardView{}, hand: map[int]int{}}
	for _, s := range o.View.Seats {
		if s.Index == o.Seat {
			b.me = s
		}
	}
	for _, c := range o.View.Cards {
		b.cards[engine.Pos{X: c.X, Y: c.Y}] = c
		b.byID[c.ID] = c
	}
	for _, h := range o.View.Hand {
		b.hand[h.ID] = h.Num
	}
	b.distLeader = b.bfsToEnemies(true, false, false)
	b.distMonster = b.bfsToEnemies(true, false, true)
	b.distNoCrush = b.bfsToEnemies(true, true, true)
	return b
}

func (b board) terrain(p engine.Pos) string {
	i := (p.Y+b.half)*b.o.View.Size + (p.X + b.half)
	if i < 0 || i >= len(b.o.View.Tiles) {
		return engine.TerrainNormal
	}
	return b.o.View.Tiles[i]
}

func (b board) team(seat int) int {
	for _, s := range b.o.View.Seats {
		if s.Index == seat {
			return s.Team
		}
	}
	return -1
}

func (b board) enemy(seat int) bool { return b.team(seat) != b.me.Team }

func (b board) enemyLeaders() []engine.SeatView {
	var out []engine.SeatView
	for _, s := range b.o.View.Seats {
		if s.Alive && s.Team != b.me.Team {
			out = append(out, s)
		}
	}
	return out
}

func dist(a, c engine.Pos) int {
	dx, dy := a.X-c.X, a.Y-c.Y
	if dx < 0 {
		dx = -dx
	}
	if dy < 0 {
		dy = -dy
	}
	return dx + dy
}

const unreachableDist = 99

// toEnemy is the walking distance from p to the nearest enemy leader,
// routing around Labyrinth walls.
func (b board) toEnemy(p engine.Pos) int {
	return b.lookupDist(b.distLeader, p)
}

// toEnemyFor is the walking distance from p to the nearest enemy leader for a
// card with def (accounting for Labyrinth, Crush, and friendly-leader blocks).
func (b board) toEnemyFor(p engine.Pos, def *engine.CardDef) int {
	if def == nil || !def.IsMonster() {
		return b.toEnemy(p)
	}
	if entersLabyrinthDef(def) {
		return b.manhattanToEnemy(p)
	}
	if def.Type != "immortal" && def.Atk >= 1500 {
		return b.lookupDist(b.distNoCrush, p)
	}
	return b.lookupDist(b.distMonster, p)
}

func (b board) manhattanToEnemy(p engine.Pos) int {
	best := unreachableDist
	for _, s := range b.enemyLeaders() {
		if d := dist(p, engine.Pos{X: s.LeaderX, Y: s.LeaderY}); d < best {
			best = d
		}
	}
	return best
}

func (b board) lookupDist(table []int, p engine.Pos) int {
	if table == nil {
		return b.manhattanToEnemy(p)
	}
	size := b.o.View.Size
	x, y := p.X+b.half, p.Y+b.half
	if x < 0 || x >= size || y < 0 || y >= size {
		return unreachableDist
	}
	return table[y*size+x]
}

func (b board) bfsToEnemies(avoidLabyrinth, avoidCrush, avoidFriendlyLeaders bool) []int {
	size := b.o.View.Size
	if size <= 0 {
		return nil
	}
	d := make([]int, size*size)
	for i := range d {
		d[i] = unreachableDist
	}
	idx := func(p engine.Pos) (int, bool) {
		x, y := p.X+b.half, p.Y+b.half
		if x < 0 || x >= size || y < 0 || y >= size {
			return 0, false
		}
		return y*size + x, true
	}
	blocked := func(p engine.Pos) bool {
		t := b.terrain(p)
		if avoidLabyrinth && t == engine.TerrainLabyrinth {
			return true
		}
		if avoidCrush && t == engine.TerrainCrush {
			return true
		}
		if avoidFriendlyLeaders {
			for _, s := range b.o.View.Seats {
				if s.Alive && s.Team == b.me.Team && s.LeaderX == p.X && s.LeaderY == p.Y {
					return true
				}
			}
		}
		return false
	}

	var queue []engine.Pos
	for _, s := range b.enemyLeaders() {
		p := engine.Pos{X: s.LeaderX, Y: s.LeaderY}
		if i, ok := idx(p); ok && d[i] == unreachableDist {
			d[i] = 0
			queue = append(queue, p)
		}
	}
	dirs := [4]engine.Pos{{X: 1}, {X: -1}, {Y: 1}, {Y: -1}}
	for head := 0; head < len(queue); head++ {
		cur := queue[head]
		ci, _ := idx(cur)
		nd := d[ci] + 1
		for _, dir := range dirs {
			next := engine.Pos{X: cur.X + dir.X, Y: cur.Y + dir.Y}
			ni, ok := idx(next)
			if !ok || d[ni] <= nd || blocked(next) {
				continue
			}
			d[ni] = nd
			queue = append(queue, next)
		}
	}
	return d
}

func entersLabyrinthDef(def *engine.CardDef) bool {
	if def == nil || !def.IsMonster() {
		return false
	}
	if def.Effect != nil && (def.Effect.Op == "breakLabyrinth" || def.Effect.Op == "enterLabyrinth") {
		return true
	}
	for _, e := range def.Abilities {
		if e.Op == "breakLabyrinth" || e.Op == "enterLabyrinth" {
			return true
		}
	}
	return false
}

// openAroundLeader counts empty, non-Labyrinth squares in the leader's summoning ring.
func (b board) openAroundLeader() int {
	if b.o.View.Size <= 0 {
		return 0
	}
	open := 0
	for dx := -1; dx <= 1; dx++ {
		for dy := -1; dy <= 1; dy++ {
			if dx == 0 && dy == 0 {
				continue
			}
			p := engine.Pos{X: b.me.LeaderX + dx, Y: b.me.LeaderY + dy}
			if p.X < -b.half || p.X > b.half || p.Y < -b.half || p.Y > b.half {
				continue
			}
			if b.terrain(p) == engine.TerrainLabyrinth || b.leaderAt(p) {
				continue
			}
			if _, occ := b.cards[p]; !occ {
				open++
			}
		}
	}
	return open
}

// def looks up a card the bot can see. Hidden cards come as engine.HiddenNum.
func (b board) def(num int) *engine.CardDef {
	if num < 0 {
		return nil
	}
	return b.o.Card(num)
}

// optionDef looks up the card a choice refers to, if it shows one.
func (b board) optionDef(num *int) *engine.CardDef {
	if num == nil {
		return nil
	}
	return b.def(*num)
}
