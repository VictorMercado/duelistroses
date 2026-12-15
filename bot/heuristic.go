package bot

import (
	"context"
	"strings"

	"duelistRoses/game/engine"
)

// Heuristic is a rule-of-thumb player: it scores every legal action and plays
// the best one, ending its turn when nothing is worth doing. It needs no
// network, so it is also what an LLM bot falls back to, and what plays for a
// human who has disconnected. Its Style sets its personality; the zero value
// is the balanced bot.
type Heuristic struct {
	Style Style
}

func (h Heuristic) Name() string { return temperamentOf(h.Style).name }

func (h Heuristic) Choose(_ context.Context, o Observation) Decision {
	b := read(o)
	p := h.plan(b)
	best, bestScore := -1, 0.0
	for i, a := range o.Legal {
		score := p.score(b, a)
		if a.Type == engine.ActEndTurn && best == -1 {
			best = i // the fallback when nothing scores above zero
			continue
		}
		if score > bestScore {
			best, bestScore = i, score
		}
	}
	if best == -1 {
		best = 0
	}
	return Decision{Index: best}
}

// plan is the bot's reading of the whole board for this decision: how strong
// each side is, whether its personality says to march or hold, and any
// turn-level tactical opportunities (combined lethal, leader emergencies,
// buff-before-attack synergies, star saving).
type plan struct {
	t      temperament
	leader engine.Pos
	// marching: monsters head for the enemy leader. Otherwise they hold near
	// their own, screening it.
	marching bool
	// Our monsters on the field and their total ATK; the enemy's visible
	// monsters (face-down cards count as a guess).
	mine, theirs        int
	myPower, theirPower int
	bestEnemyAtk        int
	// restless grows while the duel is stalled (see restlessness): the bot
	// marches, takes risks it would normally refuse, and stops ending its
	// turn with nothing done. 0 is normal play.
	restless int

	// Tactical turn-level readings.
	leaderDanger    int
	threatsToLeader map[int]bool // enemy card IDs threatening our leader
	lethalSeat      int          // enemy seat we can finish this turn (-1: none)
	needSaveStars   bool         // hold stars 1 turn for a much stronger boss in hand
	canFlipSpellNow bool         // a high-impact spell on board should fire before attacks
}

// Standoffs: after stallRounds rounds in which nothing was attacked, damaged
// or destroyed, the bot grows restless, one level a round. Each level lets a
// monster walk into reach of an enemy up to riskPerLevel ATK stronger than
// it, and attack face-down cards with riskPerLevel less ATK.
const (
	stallRounds  = 3
	riskPerLevel = 400
)

// restlessness is how far past stallRounds the duel has gone without a fight.
func (b board) restlessness() int {
	alive := 0
	for _, s := range b.o.View.Seats {
		if s.Alive {
			alive++
		}
	}
	if alive == 0 {
		return 0
	}
	return max(0, b.o.View.QuietTurns/alive-stallRounds+1)
}

func (h Heuristic) plan(b board) plan {
	p := plan{
		t:               temperamentOf(h.Style),
		leader:          engine.Pos{X: b.me.LeaderX, Y: b.me.LeaderY},
		lethalSeat:      -1,
		threatsToLeader: map[int]bool{},
	}
	for pos, c := range b.cards {
		def := b.def(c.Num)
		switch {
		case !b.enemy(c.Owner):
			if c.Owner == b.o.Seat && def != nil && def.IsMonster() {
				p.mine++
				p.myPower += b.myAtkOn(c, def, b.terrain(pos))
			}
		case c.Hidden:
			p.theirs++
			p.theirPower += hiddenGuess
		case def != nil && def.IsMonster():
			p.theirs++
			atk := b.enemyAtkOn(c, def, b.terrain(pos))
			p.theirPower += atk
			if atk > p.bestEnemyAtk {
				p.bestEnemyAtk = atk
			}
		}
	}

	p.leaderDanger, p.threatsToLeader = b.leaderDangerAndThreats(p.leader)
	p.lethalSeat = b.findLethalSeat()

	p.restless = b.restlessness()
	switch {
	case p.lethalSeat >= 0:
		p.marching = true
	case p.restless > 0:
		p.marching = true // a standoff: somebody has to go
	case p.t.muster == 0, p.mine >= p.t.muster:
		p.marching = true
	case p.mine >= 2 && float64(p.myPower) >= p.t.ratio*float64(p.theirPower):
		p.marching = true // the enemy's field is thin: no need to wait
	case b.lateAndBehind():
		p.marching = true // holding would lose on points
	}

	// Check whether we should save stars for a big boss monster affordable next turn.
	if p.mine >= 1 && p.leaderDanger == 0 && p.restless == 0 && b.me.PlaysLeft > 0 && len(b.o.View.Hand) > 0 {
		starsPerTurn := b.o.View.StarsPerTurn
		if starsPerTurn <= 0 {
			starsPerTurn = 3
		}
		bestAffAtk := 0
		bestNextAtk := 0
		for _, a := range b.o.Legal {
			if a.Type != engine.ActSummon {
				continue
			}
			if _, occ := b.cards[engine.Pos{X: a.X, Y: a.Y}]; occ {
				continue
			}
			res := b.resolveSummon(a)
			if res.def != nil && res.def.IsMonster() && !isCrushed(res.def, b.terrain(engine.Pos{X: a.X, Y: a.Y})) {
				atk := strength(res.def.Atk, res.atkMod, res.def, b.terrain(engine.Pos{X: a.X, Y: a.Y}))
				if atk > bestAffAtk {
					bestAffAtk = atk
				}
			}
		}
		for _, h := range b.o.View.Hand {
			def := b.def(h.Num)
			if def != nil && def.IsMonster() && def.Level > b.me.Stars && def.Level <= b.me.Stars+starsPerTurn {
				if def.Atk > bestNextAtk {
					bestNextAtk = def.Atk
				}
			}
		}
		if bestNextAtk >= 2000 && bestNextAtk >= bestAffAtk+500 && bestAffAtk < 1500 {
			p.needSaveStars = true
		}
	}

	// Check if we have a high-impact spell ready to flip right now (so it fires before attacks).
	for _, a := range b.o.Legal {
		if a.Type != engine.ActFlip {
			continue
		}
		c := b.byID[a.CardID]
		def := b.def(c.Num)
		if def != nil && !def.IsMonster() && def.Effect != nil {
			if p.spell(b, c, def.Effect) >= 180 {
				p.canFlipSpellNow = true
				break
			}
		}
	}

	return p
}

// findLethalSeat checks if any living enemy leader can be knocked out THIS TURN
// by our unacted monsters that can legally attack it directly plus immediate burn.
func (b board) findLethalSeat() int {
	enemies := b.enemyLeaders()
	if len(enemies) == 0 {
		return -1
	}
	// Best direct-attack damage each of our unacted cards can deal to each enemy seat.
	directBySeat := map[int]map[int]int{} // seat -> cardID -> max dmg
	for _, a := range b.o.Legal {
		if a.Type != engine.ActMove {
			continue
		}
		for _, s := range enemies {
			if s.LeaderX == a.X && s.LeaderY == a.Y {
				c := b.byID[a.CardID]
				def := b.def(c.Num)
				if def == nil || !def.IsMonster() {
					continue
				}
				dmg := b.myAtkOn(c, def, b.terrain(engine.Pos{X: a.X, Y: a.Y}))
				if directBySeat[s.Index] == nil {
					directBySeat[s.Index] = map[int]int{}
				}
				if dmg > directBySeat[s.Index][c.ID] {
					directBySeat[s.Index][c.ID] = dmg
				}
			}
		}
	}
	// Immediate burn damage from spells already on the field ready to flip.
	burnFlat := 0
	hasHalve := false
	enemyCards := 0
	for _, c := range b.cards {
		if b.enemy(c.Owner) {
			enemyCards++
		}
	}
	for _, a := range b.o.Legal {
		if a.Type != engine.ActFlip {
			continue
		}
		c := b.byID[a.CardID]
		def := b.def(c.Num)
		if def == nil || def.IsMonster() || def.Effect == nil {
			continue
		}
		switch def.Effect.Op {
		case "burn":
			burnFlat += def.Effect.Amount
		case "burnPerEnemy":
			burnFlat += def.Effect.Amount * enemyCards
		case "halveLP":
			hasHalve = true
		}
	}
	for _, s := range enemies {
		total := burnFlat
		if hasHalve {
			total += s.LP / 2
		}
		for _, dmg := range directBySeat[s.Index] {
			total += dmg
		}
		if total >= s.LP {
			return s.Index
		}
	}
	return -1
}

// gambleCeiling is the ATK a face-down monster is feared to have when a lost
// battle could end the duel.
const gambleCeiling = 3000

// hiddenGuess is what a face-down enemy card is assumed to hit for.
const hiddenGuess = 700

// lateAndBehind is true near the round limit when our team does not lead on
// LP, so a duel decided on points would be lost.
func (b board) lateAndBehind() bool {
	if len(b.o.View.Seats) == 0 || b.o.View.Round < 60 {
		return false
	}
	ours, theirs := 0, 0
	for _, s := range b.o.View.Seats {
		if !s.Alive {
			continue
		}
		if s.Team == b.me.Team {
			ours += s.LP
		} else {
			theirs += s.LP
		}
	}
	return ours <= theirs
}

func (p plan) score(b board, a engine.Action) float64 {
	target := engine.Pos{X: a.X, Y: a.Y}
	switch a.Type {
	case engine.ActChoose:
		return p.choose(b, a)
	case engine.ActSummon:
		return p.summon(b, a, target)
	case engine.ActMove:
		return p.move(b, a, target)
	case engine.ActPosition:
		return p.position(b, a)
	case engine.ActFlip:
		c := b.byID[a.CardID]
		def := b.def(c.Num)
		if def == nil {
			return 0
		}
		if def.IsMonster() {
			return p.flipMonster(b, c, def)
		}
		if def.Effect == nil {
			return 0
		}
		return p.spell(b, c, def.Effect)
	case engine.ActLeader:
		return p.leaderStep(b, target)
	}
	return 0
}

func (p plan) choose(b board, a engine.Action) float64 {
	pending := b.o.View.Pending
	if pending == nil || a.Choice >= len(pending.Options) {
		return 1
	}
	option := pending.Options[a.Choice]
	// Restoring LP: whoever on the team is lowest.
	if pending.Kind == "heal" && option.Seat != nil {
		for _, s := range b.o.View.Seats {
			if s.Index == *option.Seat {
				return 1 + 100000/float64(1+s.LP)
			}
		}
	}
	// Taking control of an enemy card: prefer the highest on-board tactical value
	// (especially one that can hit an enemy leader or is threatening our leader).
	if pending.Kind == "control" {
		if def := b.optionDef(option.Num); def != nil && def.IsMonster() {
			bestVal := float64(def.Atk)
			// Match against visible enemy cards on the board for exact ATK & position.
			for pos, c := range b.cards {
				if !b.enemy(c.Owner) || c.Hidden || c.Num != def.Num {
					continue
				}
				val := float64(b.enemyAtkOn(c, def, b.terrain(pos)))
				if b.toEnemy(pos) <= reachOf(def, b.terrain(pos)) {
					val += 2500 // can strike the enemy leader immediately!
				}
				if p.threatsToLeader[c.ID] {
					val += 1500 // removes a threat to our leader!
				}
				if val > bestVal {
					bestVal = val
				}
			}
			return 100 + bestVal
		}
		// Hidden card: low priority compared to visible monsters.
		return 5
	}
	// Reviving a spell/card from graveyard (Copycat / Magician of Faith).
	if pending.Kind == "reviveCard" {
		if def := b.optionDef(option.Num); def != nil {
			if def.IsMonster() {
				return 10 + float64(def.Atk)
			}
			if def.Effect != nil {
				return 10 + spellBaseValue(def.Effect)
			}
		}
		return 1
	}
	// Reviving, absorbing, or anything else: strongest monster, preferring high ATK/DEF.
	if def := b.optionDef(option.Num); def != nil {
		val := float64(def.Atk)
		if p.t.brace && def.Def > def.Atk {
			val = float64(def.Def)
		}
		return 10 + val
	}
	// Declining an optional choice (like absorb) scores 1 so any real monster wins.
	return 1
}

func spellBaseValue(e *engine.Effect) float64 {
	switch e.Op {
	case "destroyAll", "halveLP", "control", "controlStrongest", "revive":
		return 2000
	case "burn", "burnPerEnemy", "swords", "draw", "destroyCross", "destroyType":
		return 1500
	case "equip", "boost", "stopDefense", "destroyWeakest", "drainStars":
		return 1000
	case "heal", "healTo", "terrain", "destroySpells", "extraPlay":
		return 800
	default:
		return 300
	}
}

// --- summoning --------------------------------------------------------------

type summonResult struct {
	def          *engine.CardDef
	atkMod       int
	defMod       int
	starCost     int
	isFusion     bool
	isEquip      bool
	isBoardMerge bool
	baseAtk      int
	baseDef      int
	maxMatAtk    int
	maxMatDef    int
	cardsUsed    int
}

// resolveSummon works out what an ActSummon (1 or 2 cards, onto an empty or
// occupied square) produces, using o.Fuse when available.
func (b board) resolveSummon(a engine.Action) summonResult {
	var r summonResult
	if len(a.CardIDs) == 0 {
		return r
	}
	r.cardsUsed = len(a.CardIDs)
	d1 := b.def(b.hand[a.CardIDs[0]])
	if d1 == nil {
		return r
	}
	target := engine.Pos{X: a.X, Y: a.Y}
	terrain := b.terrain(target)

	// 2-card hand combo onto an empty square.
	if len(a.CardIDs) >= 2 {
		d2 := b.def(b.hand[a.CardIDs[1]])
		if d2 == nil {
			return r
		}
		if d1.IsMonster() {
			r.maxMatAtk = max(r.maxMatAtk, strength(d1.Atk, 0, d1, terrain))
			r.maxMatDef = max(r.maxMatDef, strength(d1.Def, 0, d1, terrain))
		}
		if d2.IsMonster() {
			r.maxMatAtk = max(r.maxMatAtk, strength(d2.Atk, 0, d2, terrain))
			r.maxMatDef = max(r.maxMatDef, strength(d2.Def, 0, d2, terrain))
		}
		if b.o.Fuse != nil {
			if fused := b.o.Fuse(d1, d2); fused != nil {
				r.def = fused
				r.isFusion = true
				r.starCost = max(cardLevel(d1), cardLevel(d2))
				return r
			}
		}
		mon, eq := d1, d2
		if !mon.IsMonster() {
			mon, eq = d2, d1
		}
		if mon.IsMonster() && eq.Effect != nil && eq.Effect.Op == "equip" {
			r.def = mon
			r.atkMod = eq.Effect.Amount
			r.defMod = eq.Effect.Amount
			r.starCost = mon.Level
			r.isEquip = true
			return r
		}
		r.def = d1
		r.starCost = cardLevel(d1)
		return r
	}

	// 1-card play onto an occupied friendly square (fusion or equip).
	if occ, occupied := b.cards[target]; occupied {
		r.isBoardMerge = true
		base := b.def(occ.Num)
		if base == nil {
			r.def = d1
			return r
		}
		if base.IsMonster() {
			r.baseAtk = b.myAtkOn(occ, base, terrain)
			r.baseDef = b.myDefOn(occ, base, terrain)
		}
		if b.o.Fuse != nil {
			if fused := b.o.Fuse(base, d1); fused != nil {
				r.def = fused
				r.isFusion = true
				r.starCost = cardLevel(d1)
				return r
			}
		}
		if base.IsMonster() && d1.Effect != nil && d1.Effect.Op == "equip" {
			r.def = base
			r.atkMod = occ.AtkMod + d1.Effect.Amount
			r.defMod = occ.DefMod + d1.Effect.Amount
			r.isEquip = true
			return r
		}
		if d1.IsMonster() && base.Effect != nil && base.Effect.Op == "equip" {
			r.def = d1
			r.atkMod = base.Effect.Amount
			r.defMod = base.Effect.Amount
			r.starCost = d1.Level
			r.isEquip = true
			return r
		}
		r.def = d1
		r.starCost = cardLevel(d1)
		return r
	}

	r.def = d1
	r.starCost = cardLevel(d1)
	return r
}

func cardLevel(d *engine.CardDef) int {
	if d != nil && d.IsMonster() {
		return d.Level
	}
	return 0
}

func (p plan) summon(b board, a engine.Action, target engine.Pos) float64 {
	res := b.resolveSummon(a)
	if res.def == nil {
		return 0
	}
	terrain := b.terrain(target)

	// --- Merging onto a card already on the board (fusion or power-up) ---
	if res.isBoardMerge {
		occ := b.cards[target]
		if isCrushed(res.def, terrain) {
			return 0 // never fuse into Crush terrain suicide
		}
		newAtk := strength(res.def.Atk, res.atkMod, res.def, terrain)
		newDef := strength(res.def.Def, res.defMod, res.def, terrain)
		if res.isEquip {
			// Equip onto an existing monster: huge bonus if it hasn't acted and unlocks a kill or lethal!
			atkGain := newAtk - res.baseAtk
			if atkGain <= 0 && newDef <= res.baseDef {
				return 0
			}
			score := 85 + p.t.merge + float64(atkGain)/25
			if !occ.Acted && occ.Owner == b.o.Seat && occ.Spellbound == 0 {
				if p.equipEnablesLethal(b, occ, res.def, newAtk) {
					return 5200
				}
				if killBonus := p.equipEnablesKill(b, occ, res.def, res.baseAtk, newAtk); killBonus > 0 {
					score += killBonus // fire BEFORE the monster attacks!
				}
			}
			// Also reward saving a monster currently in danger.
			if m := b.menace(target); m > res.baseAtk && newAtk >= m {
				score += 70
			}
			return score
		}
		// Board fusion: only fuse if the result is genuinely better than what's already there!
		if res.isFusion {
			gainAtk := newAtk - res.baseAtk
			gainDef := newDef - res.baseDef
			if gainAtk <= 0 && gainDef <= 0 {
				return 0 // downgrade fusion: never do it
			}
			if gainAtk < 200 && gainDef < 300 {
				return 0 // not worth sacrificing a hand card
			}
			score := 95 + p.t.merge + float64(gainAtk)/18 + float64(newAtk)/80
			if newAtk >= 2000 {
				score += 35
			}
			if newAtk >= 2500 {
				score += 35
			}
			// Same-turn strike bonus: a newly fused monster can act immediately if it wasn't Acted!
			score += p.sameTurnSummonImpact(b, target, res.def, newAtk, newDef)
			return score
		}
		// Fallback when o.Fuse is nil (e.g. unit tests): trust engine's worthCombining.
		return 90 + p.t.merge
	}

	// --- Non-monster spells & traps onto an empty square ---
	if !res.def.IsMonster() {
		return p.summonSpellOrTrap(b, res.def, target)
	}

	// --- Monster summon (1-card or 2-card hand fusion / monster+equip) ---
	if isCrushed(res.def, terrain) {
		return 0
	}
	atk := strength(res.def.Atk, res.atkMod, res.def, terrain)
	guard := strength(res.def.Def, res.defMod, res.def, terrain)

	// 2-card hand fusion: don't burn 2 cards unless the result is meaningfully stronger!
	if res.cardsUsed >= 2 && res.isFusion {
		if atk <= res.maxMatAtk+150 && guard <= res.maxMatDef+200 {
			return 0
		}
	}

	worth := float64(atk)
	switch {
	case p.t.brace:
		worth = float64(max(atk, guard))
	case !p.marching:
		worth = float64(atk+guard) / 2
	}
	score := 40 + worth/75

	// Reward high-impact monsters and efficient hand fusions / equips.
	if res.cardsUsed >= 2 {
		if res.isFusion {
			gain := max(atk-res.maxMatAtk, guard-res.maxMatDef)
			score += 18 + p.t.merge*0.8 + float64(gain)/40
		} else if res.isEquip {
			// Monster + equip from hand in one turn: great if it crosses a key threat threshold.
			score += 10 + p.t.merge*0.5 + float64(res.atkMod)/40
		}
	}

	if p.marching {
		score -= 2 * float64(b.toEnemyFor(target, res.def))
	} else {
		// Holding: stand between the leader and whatever comes for it.
		score -= float64(b.nearestFoe(target))
	}

	// Favored terrain gives +500 ATK/DEF and 2-square reach!
	if b := res.def.Bonus(terrain); b > 0 {
		score += 14
	} else if b < 0 {
		score -= 8
	}

	// Same-turn tactical impact (newly summoned monsters can act THIS turn!).
	impact := p.sameTurnSummonImpact(b, target, res.def, atk, guard)
	score += impact

	// Danger check: don't drop a monster where a stronger enemy kills it, unless
	// it can immediately brace in defense and hold, or it's about to kill something.
	m := b.menace(target)
	if m > atk && impact < 50 {
		if guard >= m {
			// Can switch to defense this turn and wall the enemy!
			if p.t.brace || p.leaderDanger > 0 {
				score += 12
			}
		} else {
			score -= 18
		}
	}

	// If a high-impact spell on board should fire first (e.g. Dark Hole), delay summoning.
	if p.canFlipSpellNow && score < 250 {
		score *= 0.4
	}

	// Star saving: if a much stronger boss monster is affordable next turn,
	// don't blow stars on weak fodder when we aren't under pressure.
	if p.needSaveStars && res.starCost > 0 && atk < 1500 && impact < 40 {
		return 0
	}

	return max(score, 1)
}

// sameTurnSummonImpact scores what a newly summoned monster at target can
// immediately accomplish on THIS SAME TURN (direct attack, killing a threat,
// or screening our leader).
func (p plan) sameTurnSummonImpact(b board, target engine.Pos, def *engine.CardDef, atk, guard int) float64 {
	bonus := 0.0
	// Newly summoned monsters land face-down (1-step move, or 2-step if flipped on favored terrain).
	reach := 1
	if def.Bonus(b.terrain(target)) > 0 || hasAbility(def, "fastMove", "") {
		reach = 2
	}
	// Immediate direct attack on an enemy leader!
	for _, s := range b.enemyLeaders() {
		lp := engine.Pos{X: s.LeaderX, Y: s.LeaderY}
		if b.canStepReach(target, lp, reach, def) {
			dmg := strength(def.Atk, atk-strength(def.Atk, 0, def, b.terrain(target)), def, b.terrain(lp))
			if dmg >= s.LP {
				return 4000 // summon + immediate lethal direct attack!
			}
			bonus = max(bonus, 80+float64(dmg)/20)
		}
	}
	// Immediate kill on an enemy monster within reach (especially one threatening our leader!).
	for pos, c := range b.cards {
		if !b.enemy(c.Owner) || c.Hidden {
			continue
		}
		if !b.canStepReach(target, pos, reach, def) {
			continue
		}
		theirs := b.def(c.Num)
		if theirs == nil || !theirs.IsMonster() {
			continue
		}
		tTerrain := b.terrain(pos)
		if isCrushed(def, tTerrain) {
			continue
		}
		myPow := atk - def.Bonus(b.terrain(target)) + def.Bonus(tTerrain) + battleBonus(def, theirs)
		theirStat := b.enemyAtkOn(c, theirs, tTerrain)
		if c.Defense {
			theirStat = b.enemyDefOn(c, theirs, tTerrain)
		}
		if myPow > theirStat {
			val := 40 + float64(theirStat)/50
			if p.threatsToLeader[c.ID] {
				val += 90
				if p.leaderDanger >= b.me.LP {
					val += 200
				}
			}
			if val > bonus {
				bonus = val
			}
		}
	}
	// Screening our leader from a nearby enemy monster.
	if p.leaderDanger > 0 && dist(target, p.leader) == 1 {
		for pos, c := range b.cards {
			if p.threatsToLeader[c.ID] && dist(target, pos) == 1 {
				if guard >= b.enemyAtkOn(c, b.def(c.Num), b.terrain(target)) || atk >= b.enemyAtkOn(c, b.def(c.Num), b.terrain(target)) {
					bonus = max(bonus, 55)
				}
			}
		}
	}
	return bonus
}

func (p plan) equipEnablesLethal(b board, c engine.CardView, def *engine.CardDef, newAtk int) bool {
	for _, s := range b.enemyLeaders() {
		lp := engine.Pos{X: s.LeaderX, Y: s.LeaderY}
		if b.canStepReach(engine.Pos{X: c.X, Y: c.Y}, lp, reachOfCard(c, def, b.terrain(engine.Pos{X: c.X, Y: c.Y})), def) {
			dmg := newAtk - def.Bonus(b.terrain(engine.Pos{X: c.X, Y: c.Y})) + def.Bonus(b.terrain(lp))
			if dmg >= s.LP {
				return true
			}
		}
	}
	return false
}

func (p plan) equipEnablesKill(b board, c engine.CardView, def *engine.CardDef, oldAtk, newAtk int) float64 {
	from := engine.Pos{X: c.X, Y: c.Y}
	reach := reachOfCard(c, def, b.terrain(from))
	best := 0.0
	for pos, foe := range b.cards {
		if !b.enemy(foe.Owner) || foe.Hidden {
			continue
		}
		if !b.canStepReach(from, pos, reach, def) {
			continue
		}
		theirs := b.def(foe.Num)
		if theirs == nil || !theirs.IsMonster() {
			continue
		}
		tTerrain := b.terrain(pos)
		delta := def.Bonus(tTerrain) - def.Bonus(b.terrain(from)) + battleBonus(def, theirs)
		stat := b.enemyAtkOn(foe, theirs, tTerrain)
		if foe.Defense {
			stat = b.enemyDefOn(foe, theirs, tTerrain)
		}
		if oldAtk+delta <= stat && newAtk+delta > stat {
			val := 220 + float64(stat)/20
			if p.threatsToLeader[foe.ID] {
				val += 150
			}
			if val > best {
				best = val
			}
		}
	}
	return best
}

func (p plan) summonSpellOrTrap(b board, def *engine.CardDef, target engine.Pos) float64 {
	switch {
	case def.Kind == engine.KindTrap:
		if b.openAroundLeader() <= 1 {
			return 0 // don't seal the leader's last open square
		}
		score := 28 + p.t.setCard
		// Place traps toward approaching enemies; limited traps want to be right in the path.
		nearEnemy := b.nearestFoe(target)
		score -= 1.5 * float64(nearEnemy)
		if def.Effect != nil && def.Effect.Range == "limited" && nearEnemy <= 2 {
			score += 12
		}
		// Full-range / attack traps are especially valuable when the enemy has strong monsters.
		if p.bestEnemyAtk >= 1500 && def.Effect != nil && (def.Effect.Trigger == "attack" || def.Effect.Range == "full") {
			score += 18
		}
		if p.leaderDanger > 0 {
			score += 15
		}
		if p.needSaveStars {
			score += 20 // 0-star play while saving stars for a boss!
		}
		return max(1, score)

	case def.Effect != nil && (def.Effect.Op == "equip" || def.Effect.Op == "imitation"):
		return 4 // much better played straight onto a monster

	case def.Effect != nil:
		// Evaluate playing and immediately flipping this spell on target.
		if (def.Kind == engine.KindSpell || def.Kind == engine.KindRitual) && castNow[def.Effect.Op] {
			at := engine.CardView{ID: -1, Owner: b.o.Seat, X: target.X, Y: target.Y}
			if v := p.spell(b, at, def.Effect); v >= 95 {
				// Slightly prefer safer tiles when casting immediate spells.
				posBonus := 0.0
				if b.menace(target) == 0 {
					posBonus = 2
				}
				return v - 4 + posBonus
			}
		}
		if b.openAroundLeader() <= 1 {
			return 0
		}
		return max(1, 18+p.t.setCard)
	}
	return 0
}

// castNow are the spells whose worth can be judged before they are on the
// field, so they may be played to be flipped straight away.
var castNow = map[string]bool{
	"destroyWeakest": true, "destroyAll": true, "destroyCross": true, "destroyType": true,
	"destroySpells": true, "destroySpellsCross": true,
	"spellbindType": true, "spellbindStrongest": true, "spellbindExcept": true,
	"swords": true, "stopDefense": true, "revealEnemy": true,
	"burn": true, "halveLP": true, "burnPerEnemy": true,
	"heal": true, "healTo": true, "draw": true, "extraPlay": true,
	"boost": true, "boostOwnDef": true, "swapStats": true, "cleanse": true,
	"drainStars": true, "terrain": true, "terrainHere": true,
	"revive": true, "reviveCard": true, "control": true, "controlStrongest": true,
	"ritual": true, "meteor": true, "earthshaker": true,
}

// --- moving -----------------------------------------------------------------

func (p plan) move(b board, a engine.Action, target engine.Pos) float64 {
	c := b.byID[a.CardID]
	def := b.def(c.Num)
	if def == nil {
		return 0
	}
	occupant, occupied := b.cards[target]
	if !def.IsMonster() {
		// A face-up spell (revealed by the enemy) is cast where it lands:
		// weigh it as the spell, from there.
		if castOnMove(def, c) && !occupied {
			at := c
			at.X, at.Y = target.X, target.Y
			return p.spell(b, at, def.Effect)
		}
		if occupied && !b.enemy(occupant.Owner) {
			// Power-up moving onto a monster: prioritize before that monster attacks!
			occDef := b.def(occupant.Num)
			score := 90 + p.t.merge
			if occDef != nil && occDef.IsMonster() && def.Effect != nil && def.Effect.Op == "equip" {
				curAtk := b.myAtkOn(occupant, occDef, b.terrain(target))
				newAtk := curAtk + def.Effect.Amount
				score += float64(def.Effect.Amount) / 25
				if !occupant.Acted && occupant.Owner == b.o.Seat && occupant.Spellbound == 0 {
					if p.equipEnablesLethal(b, occupant, occDef, newAtk) {
						return 5200
					}
					if kb := p.equipEnablesKill(b, occupant, occDef, curAtk, newAtk); kb > 0 {
						score += kb
					}
				}
			}
			return score
		}
		if occupied {
			// Eating a face-up or known enemy spell/trap clears the way; an unknown
			// face-down card may be a monster that destroys ours instead.
			if theirs := b.def(occupant.Num); theirs != nil && !occupant.FaceDown && !theirs.IsMonster() {
				return 65
			}
			if occupant.Hidden && occupant.Class != "" && occupant.Class != engine.KindMonster {
				return 65
			}
			return 0
		}
		// Step a blocking spell/trap out of the leader's ring when it needs room.
		from := engine.Pos{X: c.X, Y: c.Y}
		if dist(from, p.leader) == 1 && dist(target, p.leader) > 1 &&
			((b.openAroundLeader() == 0 && b.me.PlaysLeft > 0 && len(b.o.View.Hand) > 0) || p.restless > 0 || (p.marching && p.t.leaderPush > 0)) {
			return max(10, 20+float64(b.toEnemy(from)-b.toEnemy(target)))
		}
		return 0
	}

	terrain := b.terrain(target)
	power := b.myAtkOn(c, def, terrain)

	// --- Direct attack on an enemy leader ---
	for _, s := range b.enemyLeaders() {
		if s.LeaderX == target.X && s.LeaderY == target.Y {
			if power >= s.LP {
				return 5500 // the winning blow
			}
			if p.lethalSeat == s.Index {
				return 5000 + float64(power) // part of a combined lethal this turn!
			}
			// Direct attacks keep the attacker on its own square: pure LP damage!
			return 1100 + float64(power)
		}
	}

	// --- Moving onto an occupied square (merge or attack) ---
	if occupied {
		if !b.enemy(occupant.Owner) {
			return p.boardMerge(b, c, def, occupant, target)
		}
		return p.attack(b, c, def, occupant, power)
	}

	// --- Moving onto an empty square ---
	if isCrushed(def, terrain) {
		return 0
	}
	from := engine.Pos{X: c.X, Y: c.Y}
	fromTerrain := b.terrain(from)
	powerHere := b.myAtkOn(c, def, fromTerrain)
	guardHere := b.myDefOn(c, def, fromTerrain)

	// Don't leave a safe defense wall that is holding against a stronger enemy!
	if c.Defense && b.menace(from) > powerHere && guardHere >= b.menace(from) && p.t.brace && p.restless == 0 {
		return 0
	}

	if b.menace(target) > power+p.restless*riskPerLevel {
		return 0 // don't walk into the reach of something that beats us
	}

	score := 0.0
	if p.marching {
		if progress := b.toEnemyFor(from, def) - b.toEnemyFor(target, def); progress > 0 {
			score = p.t.advance * float64(progress)
			// Within reach of the enemy leader: a direct attack next turn.
			nextReach := reachOf(def, terrain)
			if b.toEnemyFor(target, def) <= nextReach {
				score += 14 + float64(power)/250
			}
		}
		// Hunting: if there's a weaker visible enemy monster nearby (especially threatening
		// our leader), close distance to kill it even if it's slightly off the direct line.
		if hunt := b.huntBonus(from, target, def, power, p.threatsToLeader); hunt > score {
			score = hunt
		}
	} else {
		// Holding: stay on the leash, and close the gap to whatever is
		// approaching so it meets a monster before it meets the leader.
		home := dist(target, p.leader)
		switch {
		case dist(from, p.leader) > p.t.home && home < dist(from, p.leader):
			score = 4 * float64(dist(from, p.leader)-home) // straying: come back
		case home <= p.t.home:
			if closer := b.threat(from) - b.threat(target); closer > 0 {
				score = 6 * float64(closer)
			}
		}
	}

	// Leader screening: step between a threatening enemy and our leader!
	if p.leaderDanger > 0 && dist(target, p.leader) == 1 && dist(from, p.leader) > 1 {
		for pos, foe := range b.cards {
			if p.threatsToLeader[foe.ID] && dist(target, pos) == 1 {
				foeDef := b.def(foe.Num)
				foeAtk := hiddenGuess
				if foeDef != nil && foeDef.IsMonster() {
					foeAtk = b.enemyAtkOn(foe, foeDef, terrain)
				}
				if power >= foeAtk || b.myDefOn(c, def, terrain) >= foeAtk {
					score = max(score, 65)
				}
			}
		}
	}

	if score == 0 && dist(from, p.leader) == 1 && dist(target, p.leader) > 1 &&
		((b.openAroundLeader() == 0 && b.me.PlaysLeft > 0 && len(b.o.View.Hand) > 0) || p.restless > 0) {
		score = 12 // clear the leader's ring when boxed in
	}

	// Favored terrain gives +500 ATK/DEF and 2-square reach: strongly prefer it!
	// Never let an unfavorable terrain turn a valid advancing move into <= 0.
	if score > 0 {
		if bonus := def.Bonus(terrain); bonus > 0 && def.Bonus(fromTerrain) <= 0 {
			score += 15
		} else if bonus > 0 {
			score += 5
		} else if bonus < 0 {
			score = max(score-6, 1)
		}
	}

	// Smart retreat: step out of reach of a monster that would beat us,
	// preferring favored terrain and better positioning rather than tying all safe squares.
	if b.menace(from) > powerHere+p.restless*riskPerLevel {
		retreat := 52.0
		if def.Bonus(terrain) > 0 {
			retreat += 10
		}
		if dist(target, p.leader) < dist(from, p.leader) {
			retreat += 4
		}
		if b.toEnemyFor(target, def) < b.toEnemyFor(from, def) {
			retreat += 3
		}
		score = max(score, retreat)
	}

	// If this move flips the monster face-up (2-square leap!), add any flip-ability value.
	if a.Flip && c.FaceDown {
		score += p.flipAbilityValue(b, c, def) * 0.5
	}

	return score
}

// boardMerge scores moving one of our monsters onto another friendly card to fuse/equip.
func (p plan) boardMerge(b board, c engine.CardView, def *engine.CardDef, occ engine.CardView, target engine.Pos) float64 {
	occDef := b.def(occ.Num)
	if occDef == nil {
		return 80 + p.t.merge
	}
	terrain := b.terrain(target)
	if b.o.Fuse != nil {
		if fused := b.o.Fuse(occDef, def); fused != nil {
			if isCrushed(fused, terrain) {
				return 0
			}
			newAtk := strength(fused.Atk, 0, fused, terrain)
			newDef := strength(fused.Def, 0, fused, terrain)
			bestOldAtk := max(b.myAtkOn(c, def, b.terrain(engine.Pos{X: c.X, Y: c.Y})), b.myAtkOn(occ, occDef, terrain))
			bestOldDef := max(b.myDefOn(c, def, b.terrain(engine.Pos{X: c.X, Y: c.Y})), b.myDefOn(occ, occDef, terrain))
			if newAtk <= bestOldAtk+100 && newDef <= bestOldDef+200 {
				return 0 // never sacrifice two board monsters for a weaker/sidegrade fusion
			}
			score := 85 + p.t.merge + float64(newAtk-bestOldAtk)/15
			if newAtk >= 2200 {
				score += 40
			}
			return score
		}
	}
	// Equip card sitting on board.
	if !occDef.IsMonster() && occDef.Effect != nil && occDef.Effect.Op == "equip" {
		return 95 + p.t.merge + float64(occDef.Effect.Amount)/25
	}
	return 80 + p.t.merge
}

// huntBonus encourages a strong monster to step closer to a killable nearby enemy monster.
func (b board) huntBonus(from, target engine.Pos, def *engine.CardDef, power int, threats map[int]bool) float64 {
	best := 0.0
	for pos, foe := range b.cards {
		if !b.enemy(foe.Owner) || foe.Hidden {
			continue
		}
		foeDef := b.def(foe.Num)
		if foeDef == nil || !foeDef.IsMonster() {
			continue
		}
		dFrom, dTo := dist(from, pos), dist(target, pos)
		if dTo >= dFrom || dFrom > 4 {
			continue
		}
		tTerrain := b.terrain(pos)
		if isCrushed(def, tTerrain) {
			continue
		}
		myPow := power - def.Bonus(b.terrain(target)) + def.Bonus(tTerrain) + battleBonus(def, foeDef)
		stat := b.enemyAtkOn(foe, foeDef, tTerrain)
		if foe.Defense {
			stat = b.enemyDefOn(foe, foeDef, tTerrain)
		}
		if myPow > stat {
			val := float64(dFrom-dTo) * (8 + float64(stat)/250)
			if threats[foe.ID] {
				val += 35
			}
			if val > best {
				best = val
			}
		}
	}
	return best
}

// attack scores moving onto an enemy card.
func (p plan) attack(b board, c engine.CardView, def *engine.CardDef, occupant engine.CardView, power int) float64 {
	at := engine.Pos{X: occupant.X, Y: occupant.Y}
	terrain := b.terrain(at)
	// Whatever threatens our leader is worth more to remove, and a holding
	// side only fights what comes near.
	near := dist(at, p.leader)
	threat := 0.0
	if near <= 3 {
		threat = p.t.guard * float64(4-near) / 3
	}
	if p.threatsToLeader[occupant.ID] {
		threat += 120
		if p.leaderDanger >= b.me.LP {
			threat += 350 // killing a lethal threat to our leader!
		}
	}
	if !p.marching && near > p.t.home+2 && !p.threatsToLeader[occupant.ID] {
		return 0
	}

	// Hidden enemy card.
	if occupant.Hidden {
		// If we know via scout/spy that it's a spell or trap, trample it for free!
		if occupant.Class != "" && occupant.Class != engine.KindMonster {
			return 80 + threat/2
		}
		if isCrushed(def, terrain) && p.restless < 2 {
			return 0 // winning onto Crush would destroy our monster!
		}
		// Never bet the duel: a strong face-down monster wins the battle and
		// the difference comes off our LP. Unless the duel is lost on points
		// anyway, in a standoff that will run out the clock.
		if power+b.me.LP <= gambleCeiling && (p.restless == 0 || !b.lateAndBehind()) {
			return 0
		}
		boldness := p.t.boldness - p.restless*riskPerLevel
		if near <= 2 {
			boldness -= 250 // more willing to clear hidden cards right next to our leader
		}
		switch {
		case power >= boldness+600:
			return 65 + threat/2
		case power >= boldness:
			return 20 + threat/2
		}
		return 0
	}

	theirs := b.def(occupant.Num)
	if theirs == nil || !theirs.IsMonster() {
		if isCrushed(def, terrain) && p.restless < 2 {
			return 0
		}
		return 75 + threat/2 // an exposed spell or trap: free to trample
	}

	// --- Exact battle evaluation (abilities, battleBonus, cancelMods, Crush) ---
	// Auto-destroy checks.
	if e := findAbility(def, "autoDestroy"); e != nil && matchesEffect(e, theirs) {
		if isCrushed(def, terrain) && threat < 200 {
			return 10
		}
		return 260 + float64(b.enemyAtkOn(occupant, theirs, terrain))/20 + threat
	}
	if !occupant.FaceDown {
		if e := findAbility(theirs, "autoDestroy"); e != nil && matchesEffect(e, def) {
			return 0 // their monster auto-destroys ours!
		}
	}

	myBattlePow := power + battleBonus(def, theirs)
	theirStat := b.enemyAtkOn(occupant, theirs, terrain)
	if occupant.Defense {
		theirStat = b.enemyDefOn(occupant, theirs, terrain)
	}
	theirStat += battleBonus(theirs, def)

	// cancelMods negates mods/auras on the opposing monster.
	if !occupant.FaceDown && hasAbility(theirs, "cancelMods", "") {
		myBattlePow = max(0, def.Atk+def.Bonus(terrain)+battleBonus(def, theirs))
	}
	if hasAbility(def, "cancelMods", "") {
		base := theirs.Atk
		if occupant.Defense {
			base = theirs.Def
		}
		theirStat = max(0, base+theirs.Bonus(terrain)+battleBonus(theirs, def))
	}

	// Check lethal battle damage against an attack-position enemy monster!
	if !occupant.Defense && myBattlePow > theirStat && !hasAbility(theirs, "noBattleDamage", "") && !hasAbility(def, "noBattleDamage", "") {
		dmg := myBattlePow - theirStat
		for _, s := range b.enemyLeaders() {
			if s.Index == occupant.Owner && dmg >= s.LP {
				return 5400 // lethal battle damage!
			}
		}
	}

	// Penalty if winning steps onto Crush terrain (kills our own monster!) or triggers
	// a nasty face-up destroyed ability (destroyFoe, blastOnDestroy, spellbindFoe).
	selfLossPenalty := 0.0
	if isCrushed(def, terrain) && p.restless < 2 {
		selfLossPenalty += float64(power) / 8
	}
	if !occupant.FaceDown {
		if hasAbility(theirs, "destroyFoe", "destroyed") || hasAbility(theirs, "destroyFoe", "anyDestroy") ||
			hasAbility(theirs, "blastOnDestroy", "destroyed") || hasAbility(theirs, "blastOnDestroy", "") {
			selfLossPenalty += float64(power) / 10
		}
		if hasAbility(theirs, "spellbindFoe", "destroyed") {
			selfLossPenalty += 35
		}
	}

	switch {
	case myBattlePow > theirStat:
		// Prioritize eliminating the strongest enemy threat; avoid wasting a boss
		// monster's overkill on a defense wall (where overkill deals 0 LP damage).
		score := 210 + float64(theirStat)/12 + threat - selfLossPenalty
		if !occupant.Defense && !hasAbility(theirs, "noBattleDamage", "") {
			score += (0.04 + p.t.lpDamage) * float64(myBattlePow-theirStat)
		} else {
			// Minimal overkill preference on defense walls so weaker attackers clear them.
			score -= float64(myBattlePow-theirStat) / 50
		}
		// The winner stands on the square: will something there beat it?
		if b.menaceExcept(at, occupant.ID) > power {
			// Scale counterattack fear by how much stronger our monster is than what we killed.
			counter := p.t.counter
			if power > theirStat+600 && !p.threatsToLeader[occupant.ID] {
				counter += float64(power-theirStat) / 25
			}
			score -= counter
		}
		// If a high-impact spell on board should fire first, let the spell score higher.
		if p.canFlipSpellNow && threat < 200 {
			score *= 0.6
		}
		if score <= 0 && selfLossPenalty > 0 {
			return 0 // don't suicide a boss onto Crush for a weak monster
		}
		return max(score, 1)

	case myBattlePow == theirStat && !occupant.Defense:
		// Trading: great if it removes a threat to our leader or breaks a standoff!
		if p.restless >= 2 {
			return max(p.t.trade, float64(p.restless)*15) + threat
		}
		return p.t.trade + threat
	case p.restless >= 4 && !occupant.Defense && myBattlePow+b.me.LP > theirStat:
		// Deep standoff deadlock breaker: sacrifice to clear a clogged lane.
		return float64(p.restless) * 5
	}
	return 0
}

// --- flipping monsters & battle position ------------------------------------

func (p plan) flipMonster(b board, c engine.CardView, def *engine.CardDef) float64 {
	val := p.flipAbilityValue(b, c, def)
	// Also flip if standing on an aura/turn monster already in defense.
	if c.Defense {
		val += p.auraValue(b, c, def)
	}
	return val
}

func (p plan) flipAbilityValue(b board, c engine.CardView, def *engine.CardDef) float64 {
	score := 0.0
	at := engine.Pos{X: c.X, Y: c.Y}
	for _, e := range monsterAbilities(def) {
		if e.On != "flip" {
			continue
		}
		switch e.Op {
		case "boost", "boostPerGrave", "boostPerField", "boostIfLeader", "copyStrongest":
			score += 95
		case "destroyNear":
			enemiesNear, ownNear := 0, 0
			rad := max(e.Radius, 1)
			for pos, m := range b.cards {
				if m.ID == c.ID || dist(pos, at) > rad {
					continue
				}
				if b.enemy(m.Owner) {
					enemiesNear++
				} else {
					ownNear++
				}
			}
			if enemiesNear > ownNear {
				score += float64(140 * (enemiesNear - ownNear))
			}
		case "destroyRandom":
			if p.theirs > p.mine {
				score += 110
			}
		case "heal":
			if b.me.LP <= 3500 {
				score += 100
			}
		case "maxStars":
			if b.me.Stars < b.o.View.MaxStars-2 {
				score += 130
			}
		case "extraPlay":
			if len(b.o.View.Hand) > 0 {
				score += 120
			}
		case "summon", "reviveSpell", "controlAll":
			score += 140
		case "reveal":
			hidden := 0
			for _, m := range b.cards {
				if b.enemy(m.Owner) && m.Hidden {
					hidden++
				}
			}
			if hidden >= 2 {
				score += 80
			}
		case "bind":
			if p.theirs > 0 {
				score += 95
			}
		case "unbind":
			for _, m := range b.cards {
				if !b.enemy(m.Owner) && m.Spellbound != 0 {
					score += 90
					break
				}
			}
		case "terrain":
			if swing := b.terrainSwing(at, e); swing > 300 {
				score += 80 + float64(swing)/20
			}
		}
	}
	return score
}

func (p plan) auraValue(b board, c engine.CardView, def *engine.CardDef) float64 {
	score := 0.0
	for _, e := range monsterAbilities(def) {
		if e.On != "aura" && e.On != "turn" {
			continue
		}
		switch e.Op {
		case "auraBoost":
			if e.Amount > 0 && p.mine >= 2 {
				score += 95
			} else if e.Amount < 0 && p.theirs >= 1 {
				score += 95
			}
		case "auraMove", "starsPlus", "noSpells", "noTraps", "noControl", "dragonWard", "damagePlus", "equipPlus":
			score += 90
		case "heal":
			if b.me.LP <= 3800 {
				score += 85
			}
		case "evolve", "boost", "souleater", "caratPull":
			score += 85
		}
	}
	return score
}

func (p plan) position(b board, a engine.Action) float64 {
	if !a.Defense {
		return 0
	}
	c := b.byID[a.CardID]
	def := b.def(c.Num)
	if def == nil {
		return 0
	}
	here := engine.Pos{X: c.X, Y: c.Y}
	atk := b.myAtkOn(c, def, b.terrain(here))
	guard := b.myDefOn(c, def, b.terrain(here))
	threat := b.menace(here)

	// Flip-to-defense: activates aura/turn/flip abilities while bracing!
	if a.Flip && c.FaceDown {
		abilityVal := p.auraValue(b, c, def) + p.flipAbilityValue(b, c, def)
		if abilityVal > 0 && (threat <= guard || threat == 0) {
			if threat > atk && guard >= threat {
				return 175 + abilityVal*0.5
			}
			return abilityVal
		}
		return 0
	}

	if threat > atk {
		// Cornered by a stronger monster: brace rather than take the hit in attack.
		if !p.t.brace && b.canEscape(c, def) {
			return 0
		}
		if guard >= threat {
			return 165 // the wall holds and the attacker pays for trying
		}
		if b.canEscape(c, def) {
			return 0
		}
		return 125 // the monster falls either way, but the leader keeps its LP
	}
	// A wall beside the leader, with enemies about, digs in when it is the
	// sturdier way round.
	if p.t.brace && !p.marching && guard > atk && dist(here, p.leader) <= 1 && b.nearestFoe(here) <= 3 {
		return 25
	}
	return 0
}

// --- the deck leader --------------------------------------------------------

func (p plan) leaderStep(b board, target engine.Pos) float64 {
	here := p.leader
	lp := b.me.LP
	dangerHere, dangerThere := p.leaderDanger, b.leaderDanger(target)
	_, eats := b.cards[target]

	if dangerThere >= lp && dangerThere >= dangerHere {
		return 0 // never step into a killing blow
	}
	// Getting out of reach. Eating one of our own cards to get there costs
	// the card: only when staying would be deadly or the danger is next door.
	if dangerThere < dangerHere {
		if eats && dangerHere < lp && b.threat(here) > 1 {
			return 0
		}
		score := 40 + float64(dangerHere-dangerThere)/80
		if dangerHere >= lp {
			score += 360
		}
		// Prefer escape squares with more open summoning slots and further from enemies.
		score += float64(b.openAroundPos(target)) * 2.5
		score += float64(b.threat(target)) * 1.5
		if eats {
			score -= 25
		}
		return score
	}
	if dangerThere > dangerHere {
		return 0
	}

	// Don't block our own monsters from attacking the enemy leader: if we are
	// standing directly adjacent to the enemy leader, step back to distance 2.
	if b.toEnemy(here) == 1 && b.toEnemy(target) == 2 && dangerThere == dangerHere {
		if !eats || (p.restless >= 4 && b.openAroundLeader() == 0) {
			return 25
		}
	}

	// Proactive evasion: if an enemy monster is 2 steps away and closing in while
	// we aren't aggressively pushing (or our LP is low), back up before getting cornered.
	if !eats && p.restless == 0 && dangerHere == 0 && (p.t.leaderPush == 0 || lp <= 1500) && b.threat(here) <= 2 && b.threat(target) > b.threat(here) {
		if b.openAroundPos(target) >= 2 {
			return 35 + float64(b.openAroundPos(target))
		}
	}

	// Taking the summoning ground forward. The leader stops short of the
	// enemy leader's own ring, where its monsters appear.
	if (p.t.leaderPush > 0 || p.restless > 0) && p.marching && b.me.PlaysLeft > 0 && len(b.o.View.Hand) > 0 {
		progress := b.toEnemy(here) - b.toEnemy(target)
		nerve := min(0.8, p.t.leaderNerve+0.1*float64(p.restless))
		push := max(p.t.leaderPush, 20*float64(p.restless))
		minDist := 3
		if p.restless >= 3 {
			minDist = 2
			if eats && b.cards[target].Spellbound < 0 {
				minDist = 1
			}
		}
		if progress > 0 && b.toEnemy(target) >= minDist && float64(dangerThere) <= nerve*float64(lp) {
			if !eats {
				// Prefer squares with more open summoning ground around them.
				return push + float64(b.openAroundPos(target))*0.5
			}
			// Boxed in and stalled: eat a blocking own card if nothing can step aside,
			// or eat a permanently spellbound own card clogging the lane.
			if p.restless > 0 && (b.openAroundLeader() == 0 || p.restless >= 2 || b.cards[target].Spellbound < 0) {
				return max(5, push-30)
			}
		}
	}
	return 0
}

// openAroundPos counts empty non-Labyrinth squares in the 3x3 ring around p.
func (b board) openAroundPos(center engine.Pos) int {
	if b.o.View.Size <= 0 {
		return 0
	}
	open := 0
	for dx := -1; dx <= 1; dx++ {
		for dy := -1; dy <= 1; dy++ {
			if dx == 0 && dy == 0 {
				continue
			}
			p := engine.Pos{X: center.X + dx, Y: center.Y + dy}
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

// leaderDanger is how much ATK could hit a leader standing on p next turn:
// every visible enemy monster within its reach, and a guess for face-down
// cards right next to it.
func (b board) leaderDanger(p engine.Pos) int {
	total, _ := b.leaderDangerAndThreats(p)
	return total
}

func (b board) leaderDangerAndThreats(p engine.Pos) (int, map[int]bool) {
	total := 0
	threats := map[int]bool{}
	terrain := b.terrain(p)
	for pos, c := range b.cards {
		if !b.enemy(c.Owner) || c.Spellbound != 0 {
			continue
		}
		if c.Hidden {
			if dist(pos, p) <= 1 {
				total += hiddenGuess
				threats[c.ID] = true
			}
			continue
		}
		def := b.def(c.Num)
		if def == nil || !def.IsMonster() {
			continue
		}
		if b.canStepReach(pos, p, reachOfCard(c, def, b.terrain(pos)), def) {
			total += b.enemyAtkOn(c, def, terrain)
			threats[c.ID] = true
		}
	}
	return total, threats
}

// --- reading the board -------------------------------------------------------

// reachOf is how far a monster moves: two squares on terrain it favours.
func reachOf(def *engine.CardDef, terrain string) int {
	if def.Bonus(terrain) > 0 || hasAbility(def, "fastMove", "") {
		return 2
	}
	return 1
}

func reachOfCard(c engine.CardView, def *engine.CardDef, terrain string) int {
	if c.FaceDown {
		// Face-down monsters can still flip-move 2 squares if on favored terrain or fastMove.
		return reachOf(def, terrain)
	}
	return reachOf(def, terrain)
}

// canStepReach reports whether a monster at from with given reach (1 or 2) can
// actually reach to without walking through occupied or blocked intermediate tiles.
func (b board) canStepReach(from, to engine.Pos, reach int, def *engine.CardDef) bool {
	d := dist(from, to)
	if d == 0 || d > reach {
		return false
	}
	if d == 1 {
		return true
	}
	// d == 2: at least one orthogonal intermediate square must be open and walkable.
	dirs := [4]engine.Pos{{X: 1}, {X: -1}, {Y: 1}, {Y: -1}}
	for _, dir := range dirs {
		mid := engine.Pos{X: from.X + dir.X, Y: from.Y + dir.Y}
		if dist(mid, to) != 1 {
			continue
		}
		if mid.X < -b.half || mid.X > b.half || mid.Y < -b.half || mid.Y > b.half {
			continue
		}
		if _, occ := b.cards[mid]; occ || b.leaderAt(mid) {
			continue
		}
		t := b.terrain(mid)
		if t == engine.TerrainLabyrinth && !entersLabyrinthDef(def) {
			continue
		}
		if isCrushed(def, t) {
			continue
		}
		return true
	}
	return false
}

// threat is the distance from p to the nearest enemy card.
func (b board) threat(p engine.Pos) int {
	best := 99
	for pos, c := range b.cards {
		if b.enemy(c.Owner) {
			if d := dist(p, pos); d < best {
				best = d
			}
		}
	}
	return best
}

// nearestFoe is the distance from p to the nearest enemy card or leader.
func (b board) nearestFoe(p engine.Pos) int {
	return min(b.threat(p), b.toEnemy(p))
}

// strength is a monster stat with its modifier, fighting on a terrain.
func strength(base, mod int, def *engine.CardDef, terrain string) int {
	if v := base + mod + def.Bonus(terrain); v > 0 {
		return v
	}
	return 0
}

// myAtkOn / myDefOn use the engine's exact precomputed Legal.Strength (which
// includes all active auras, absorbed stats, shapesnatch, etc.) when present.
func (b board) myAtkOn(c engine.CardView, def *engine.CardDef, terrain string) int {
	if b.o.View.Legal != nil {
		if byT, ok := b.o.View.Legal.Strength[c.ID]; ok {
			if st, ok := byT[terrain]; ok {
				return st.Atk
			}
		}
	}
	return strength(def.Atk, c.AtkMod, def, terrain)
}

func (b board) myDefOn(c engine.CardView, def *engine.CardDef, terrain string) int {
	if b.o.View.Legal != nil {
		if byT, ok := b.o.View.Legal.Strength[c.ID]; ok {
			if st, ok := byT[terrain]; ok {
				return st.Def
			}
		}
	}
	return strength(def.Def, c.DefMod, def, terrain)
}

// enemyAtkOn / enemyDefOn adjust an enemy's visible on-board stats (which
// already include auras and mods) to a target terrain.
func (b board) enemyAtkOn(c engine.CardView, def *engine.CardDef, terrain string) int {
	if def == nil {
		return c.Atk
	}
	if c.Atk > 0 || c.Terrain != 0 {
		return max(0, c.Atk-c.Terrain+def.Bonus(terrain))
	}
	return strength(def.Atk, c.AtkMod, def, terrain)
}

func (b board) enemyDefOn(c engine.CardView, def *engine.CardDef, terrain string) int {
	if def == nil {
		return c.Def
	}
	if c.Def > 0 || c.Terrain != 0 {
		return max(0, c.Def-c.Terrain+def.Bonus(terrain))
	}
	return strength(def.Def, c.DefMod, def, terrain)
}

func isCrushed(def *engine.CardDef, terrain string) bool {
	return terrain == engine.TerrainCrush && def != nil && def.IsMonster() && def.Type != "immortal" && def.Atk >= 1500
}

func monsterAbilities(def *engine.CardDef) []*engine.Effect {
	if def == nil || !def.IsMonster() {
		return nil
	}
	if def.Effect == nil {
		return def.Abilities
	}
	if len(def.Abilities) == 0 {
		return []*engine.Effect{def.Effect}
	}
	out := make([]*engine.Effect, 0, 1+len(def.Abilities))
	out = append(out, def.Effect)
	return append(out, def.Abilities...)
}

func hasAbility(def *engine.CardDef, op, on string) bool {
	for _, e := range monsterAbilities(def) {
		if e.Op == op && (on == "" || e.On == on) {
			return true
		}
	}
	return false
}

func findAbility(def *engine.CardDef, op string) *engine.Effect {
	for _, e := range monsterAbilities(def) {
		if e.Op == op {
			return e
		}
	}
	return nil
}

func matchesEffect(e *engine.Effect, def *engine.CardDef) bool {
	if e == nil || def == nil || !def.IsMonster() {
		return false
	}
	if len(e.Types) > 0 && !has(e.Types, def.Type) {
		return false
	}
	if len(e.Attrs) > 0 && !has(e.Attrs, def.Attribute) {
		return false
	}
	if e.Name != "" && !strings.Contains(strings.ToLower(def.Name), strings.ToLower(e.Name)) {
		return false
	}
	if len(e.Nums) > 0 {
		found := false
		for _, n := range e.Nums {
			if n == def.Num {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	if e.MaxAtk > 0 && def.Atk > e.MaxAtk {
		return false
	}
	return true
}

func battleBonus(att, foe *engine.CardDef) int {
	if att == nil || foe == nil {
		return 0
	}
	total := 0
	for _, e := range monsterAbilities(att) {
		if e.Op == "battleBonus" && matchesEffect(e, foe) {
			total += e.Amount
		}
	}
	return total
}

// menace is the attack of the strongest visible enemy monster that could hit
// p on its next turn, counted on p's terrain where the battle would happen.
// Face-down enemies are unknown and ignored.
func (b board) menace(p engine.Pos) int { return b.menaceExcept(p, -1) }

// menaceExcept is menace leaving one card out (one about to be destroyed).
func (b board) menaceExcept(p engine.Pos, skip int) int {
	worst := 0
	terrain := b.terrain(p)
	for pos, c := range b.cards {
		if c.ID == skip || !b.enemy(c.Owner) || c.Hidden || c.Spellbound != 0 {
			continue
		}
		def := b.def(c.Num)
		if def == nil || !def.IsMonster() {
			continue
		}
		if !b.canStepReach(pos, p, reachOfCard(c, def, b.terrain(pos)), def) {
			continue
		}
		if atk := b.enemyAtkOn(c, def, terrain); atk > worst {
			worst = atk
		}
	}
	return worst
}

// canEscape is true when the card has a legal step to an empty square that
// no stronger enemy can reach.
func (b board) canEscape(c engine.CardView, def *engine.CardDef) bool {
	for _, a := range b.o.Legal {
		if a.Type != engine.ActMove || a.CardID != c.ID {
			continue
		}
		p := engine.Pos{X: a.X, Y: a.Y}
		if _, occupied := b.cards[p]; occupied || b.leaderAt(p) {
			continue
		}
		if isCrushed(def, b.terrain(p)) {
			continue
		}
		if b.menace(p) <= b.myAtkOn(c, def, b.terrain(p)) {
			return true
		}
	}
	return false
}

func (b board) leaderAt(p engine.Pos) bool {
	for _, s := range b.o.View.Seats {
		if s.Alive && s.LeaderX == p.X && s.LeaderY == p.Y {
			return true
		}
	}
	return false
}

// --- spells -----------------------------------------------------------------

// terrainSwing computes the net power swing (our gain minus enemy gain, plus
// Crush kills!) of changing terrain around center with effect e.
func (b board) terrainSwing(center engine.Pos, e *engine.Effect) int {
	if e == nil || e.Terrain == "" {
		return 0
	}
	radius := e.Radius
	if e.Op == "terrainHere" {
		radius = 0
	}
	swing := 0
	for pos, c := range b.cards {
		if dist(pos, center) > radius {
			continue
		}
		if b.leaderAt(pos) {
			continue
		}
		if c.Hidden {
			continue
		}
		def := b.def(c.Num)
		if def == nil || !def.IsMonster() {
			continue
		}
		oldT := b.terrain(pos)
		if oldT == e.Terrain {
			continue
		}
		foe := b.enemy(c.Owner)
		// Crush terrain instantly destroys 1500+ non-immortal monsters!
		if isCrushed(def, e.Terrain) {
			val := b.enemyAtkOn(c, def, oldT) + 600
			if foe {
				swing += val
			} else {
				swing -= val
			}
			continue
		}
		delta := def.Bonus(e.Terrain) - def.Bonus(oldT)
		if foe {
			swing -= delta
		} else {
			swing += delta
		}
	}
	return swing
}

// spell scores activating one of our own face-down spells.
func (p plan) spell(b board, spell engine.CardView, e *engine.Effect) float64 {
	mine, theirs := 0, 0
	myPower, theirPower := 0, 0
	myLine, theirLine := 0, 0
	myLinePow, theirLinePow := 0, 0
	myMatch, theirMatch := 0, 0
	myMatchPow, theirMatchPow := 0, 0
	mySpells, theirSpells := 0, 0
	myLineSpells, theirLineSpells := 0, 0
	myBound := 0
	theirHidden := 0
	defenseSwing := 0
	swapSwing := 0

	for pos, c := range b.cards {
		if c.ID == spell.ID {
			continue
		}
		foe := b.enemy(c.Owner)
		inLine := pos.X == spell.X || pos.Y == spell.Y
		def := b.def(c.Num)
		isMon := def != nil && def.IsMonster()
		selected := isMon && matchesEffect(e, def)
		pow := hiddenGuess
		if !c.Hidden && isMon {
			if foe {
				pow = b.enemyAtkOn(c, def, b.terrain(pos))
			} else {
				pow = b.myAtkOn(c, def, b.terrain(pos))
			}
		}

		switch {
		case foe:
			theirs++
			if c.Hidden {
				theirHidden++
				theirPower += hiddenGuess
				if inLine {
					theirLine++
					theirLinePow += hiddenGuess
				}
			} else if isMon {
				theirPower += pow
				if inLine {
					theirLine++
					theirLinePow += pow
				}
				if selected {
					theirMatch++
					theirMatchPow += pow
				}
				if c.Defense && c.Def > c.Atk {
					defenseSwing += c.Def - c.Atk
				}
				swapSwing -= (c.Def - c.Atk)
			} else {
				theirSpells++
				if inLine {
					theirLineSpells++
				}
			}
		default:
			mine++
			if isMon {
				myPower += pow
				if inLine {
					myLine++
					myLinePow += pow
				}
				if selected {
					myMatch++
					myMatchPow += pow
				}
				swapSwing += (c.Def - c.Atk)
			} else {
				mySpells++
				if inLine {
					myLineSpells++
				}
			}
			if c.Spellbound != 0 {
				myBound++
			}
		}
	}

	// Minimum enemy LP for lethal burn detection.
	minEnemyLP := 999999
	for _, s := range b.enemyLeaders() {
		if s.LP < minEnemyLP {
			minEnemyLP = s.LP
		}
	}

	// A careful player heals earlier.
	healAt := 0
	if p.t.brace {
		healAt = 1000
	}
	switch e.Op {
	case "ritual":
		// Only offered when the sacrifices are there: big boss summon!
		return 260
	case "burn":
		if e.Amount >= minEnemyLP {
			return 5300 // lethal burn!
		}
		if p.lethalSeat >= 0 {
			return 4900
		}
		return 160 + float64(e.Amount)/20
	case "halveLP":
		if p.lethalSeat >= 0 {
			return 4950
		}
		// Even better when we have monsters on board (they get +half LP ATK!).
		return 230 + float64(p.mine)*40
	case "burnPerEnemy":
		dmg := e.Amount * theirs
		if dmg >= minEnemyLP {
			return 5300
		}
		if p.lethalSeat >= 0 && dmg > 0 {
			return 4900
		}
		if dmg > 0 {
			return 80 + float64(dmg)/15
		}
	case "draw":
		return 240 // always draw before making other decisions
	case "extraPlay":
		if len(b.o.View.Hand) > 0 {
			return 225 // gain the extra play early
		}
	case "heal":
		if b.me.LP <= 4000-e.Amount/2+healAt || p.leaderDanger >= b.me.LP {
			return 150 + float64(4000-b.me.LP)/40
		}
	case "healTo":
		if b.me.LP <= 2500+healAt || p.leaderDanger >= b.me.LP {
			return 160 + float64(3000-b.me.LP)/30
		}
	case "destroyAll":
		// Power-based Dark Hole: wipe whenever we clear way more enemy power or save our leader!
		diff := theirPower - myPower
		if diff >= 1200 || (p.leaderDanger >= b.me.LP && theirs > 0) || theirs >= mine+2 {
			return 280 + float64(max(diff, 0))/25
		}
	case "destroyCross":
		diff := theirLinePow - myLinePow
		if diff >= 400 || (theirLine > myLine && diff >= 0) {
			return 220 + float64(max(diff, 0))/20 + float64(theirLine-myLine)*20
		}
	case "destroySpells":
		if theirSpells > mySpells {
			return 140 + float64(theirSpells-mySpells)*30
		}
	case "destroySpellsCross":
		if theirLineSpells > myLineSpells {
			return 135 + float64(theirLineSpells-myLineSpells)*30
		}
	case "destroyType", "spellbindType":
		diff := theirMatchPow - myMatchPow
		if diff >= 500 || (theirMatch > myMatch && diff >= 0) {
			return 220 + float64(max(diff, 0))/20
		}
	case "destroyWeakest":
		// The weakest face-up monster on the whole field, either side.
		var weakest *engine.CardView
		for _, c := range b.cards {
			if def := b.def(c.Num); c.ID != spell.ID && !c.Hidden && !c.FaceDown && def != nil && def.IsMonster() {
				if weakest == nil || c.Atk < weakest.Atk {
					c := c
					weakest = &c
				}
			}
		}
		if weakest != nil && b.enemy(weakest.Owner) {
			bonus := 0.0
			if p.threatsToLeader[weakest.ID] {
				bonus = 120
			}
			return 180 + float64(weakest.Atk)/25 + bonus
		}
	case "spellbindStrongest":
		// Binds the strongest monster on the whole field (either side).
		var strongest *engine.CardView
		for _, c := range b.cards {
			if def := b.def(c.Num); c.ID != spell.ID && !c.Hidden && def != nil && def.IsMonster() {
				if strongest == nil || c.Atk > strongest.Atk {
					c := c
					strongest = &c
				}
			}
		}
		if strongest != nil && b.enemy(strongest.Owner) && strongest.Spellbound == 0 {
			return 185 + float64(strongest.Atk)/25
		}
	case "spellbindExcept":
		if theirs > mine && theirPower > myPower {
			return 140
		}
	case "swords":
		if theirs >= 2 || p.leaderDanger > 0 || (p.t.brace && theirs >= 1) || p.bestEnemyAtk >= 1800 {
			return 210 + float64(theirPower)/50
		}
	case "stopDefense":
		if defenseSwing >= 400 && p.mine >= 1 {
			return 225 + float64(defenseSwing)/15
		}
	case "revealEnemy":
		if theirHidden >= 2 || (theirHidden >= 1 && p.leaderDanger > 0) {
			return 110 + float64(theirHidden)*15
		}
	case "revive":
		// Check if any graveyard actually has a worthwhile monster (for castNow evaluation).
		bestGrave := 0
		for _, s := range b.o.View.Seats {
			for _, num := range s.Graveyard {
				if d := b.def(num); d != nil && d.IsMonster() && d.Atk > bestGrave {
					bestGrave = d.Atk
				}
			}
		}
		if bestGrave >= 1200 && p.mine < b.o.View.MaxMonsters {
			return 190 + float64(bestGrave)/25
		}
		if spell.ID >= 0 { // already on board and engine offered ActFlip
			return 150 + float64(bestGrave)/25
		}
	case "reviveCard":
		if spell.ID >= 0 {
			return 135
		}
	case "control", "controlStrongest":
		if p.bestEnemyAtk >= 1200 || p.leaderDanger > 0 {
			return 250 + float64(p.bestEnemyAtk)/20
		}
		if spell.ID >= 0 && theirs > 0 {
			return 160
		}
	case "boost":
		if myMatch > theirMatch {
			return 200 + float64(myMatch-theirMatch)*35 // cast BEFORE attacking!
		}
	case "boostOwnDef":
		if mine >= 2 || (p.t.brace && mine >= 1) {
			return 65 + float64(mine)*10
		}
	case "swapStats":
		if swapSwing >= 600 {
			return 200 + float64(swapSwing)/20
		}
	case "cleanse":
		if myBound > 0 {
			return 150 + float64(myBound)*30
		}
	case "terrain", "terrainHere":
		if swing := b.terrainSwing(engine.Pos{X: spell.X, Y: spell.Y}, e); swing >= 400 {
			return 190 + float64(swing)/15
		}
	case "drainStars":
		enemyStars := 0
		for _, s := range b.enemyLeaders() {
			enemyStars += s.Stars
		}
		if enemyStars >= 3 {
			return 140 + float64(enemyStars)*12
		}
	case "shift":
		// Teleports our strongest monster to the spell's square.
		if b.toEnemy(engine.Pos{X: spell.X, Y: spell.Y}) <= 2 {
			return 110
		}
	case "meteor", "earthshaker":
		if theirPower >= myPower+1000 {
			return 160
		}
	case "creatureSwap":
		if p.bestEnemyAtk >= 1800 && p.mine >= 1 && p.myPower/max(p.mine, 1)+500 < p.bestEnemyAtk {
			return 150
		}
	}
	return 0
}

func has(list []string, v string) bool {
	for _, item := range list {
		if item == v {
			return true
		}
	}
	return false
}

// castOnMove is a face-up spell that moving casts (see engine actMove);
// power-ups are used by moving them onto a monster instead.
func castOnMove(def *engine.CardDef, c engine.CardView) bool {
	if c.FaceDown || def.Kind != engine.KindSpell || def.Effect == nil {
		return false
	}
	switch def.Effect.Op {
	case "equip", "imitation", "morph":
		return false
	}
	return true
}
