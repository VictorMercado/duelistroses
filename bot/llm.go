package bot

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"strings"
	"sync/atomic"
	"time"

	"github.com/anthropics/anthropic-sdk-go/v2"

	"duelistRoses/game/engine"
)

// LLM is a player driven by Claude. Each decision is one request: the model is
// shown the board as text and the numbered legal actions, and answers with the
// number it picks. Because it can only pick from that list it cannot make an
// illegal move, and if the request fails, times out or is refused, the
// heuristic bot's choice is used instead, so the game never waits on it.
type LLM struct {
	client   anthropic.Client
	model    string
	name     string
	fallback Heuristic
	// Timeout bounds one decision.
	Timeout time.Duration
	usage   usageCounters
}

// Model is a Claude model players can pick for an LLM opponent.
type Model struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Note  string `json:"note"`
	// Prices in US dollars per million tokens (zero: not known).
	InputPerM     float64 `json:"inputPerM,omitempty"`
	OutputPerM    float64 `json:"outputPerM,omitempty"`
	CacheReadPerM float64 `json:"cacheReadPerM,omitempty"`
}

// DefaultModel plays when nothing else is chosen.
const DefaultModel = "claude-opus-5-5"

// Models are the choices offered in the lobby, strongest first.
var Models = []Model{
	{ID: "claude-opus-5-5", Label: "Opus", Note: "strongest, slowest", InputPerM: 4, OutputPerM: 20, CacheReadPerM: 0.20},
	{ID: "claude-sonnet-5-5", Label: "Sonnet", Note: "balanced", InputPerM: 2, OutputPerM: 10, CacheReadPerM: 0.20},
	{ID: "claude-haiku-5-5", Label: "Haiku", Note: "fastest, cheapest", InputPerM: 0.10, OutputPerM: 0.50, CacheReadPerM: 0.01},
}

// FindModel returns the offered model with this ID.
func FindModel(id string) (Model, bool) {
	for _, m := range Models {
		if m.ID == id {
			return m, true
		}
	}
	return Model{}, false
}

// effortFor is how hard a model thinks about each move. One move in a game
// should be quick, so the big models answer at low effort; Haiku is fast
// enough to think at medium, which it needs to read the board well.
func effortFor(model string) anthropic.OutputConfigEffort {
	if strings.Contains(model, "haiku") {
		return anthropic.OutputConfigEffortMedium
	}
	return anthropic.OutputConfigEffortLow
}

// NewLLM uses the SDK's default credentials (ANTHROPIC_API_KEY, or a profile
// from `ant auth login`).
func NewLLM(model string) *LLM {
	if model == "" {
		model = DefaultModel
	}
	name := "Claude"
	if m, ok := FindModel(model); ok {
		name = "Claude " + m.Label
	}
	return &LLM{client: anthropic.NewClient(), model: model, name: name, Timeout: 45 * time.Second}
}

func (l *LLM) Name() string { return l.name }

// Model is the model ID this player asks.
func (l *LLM) Model() string { return l.model }

// Usage is what an LLM player has spent so far.
type Usage struct {
	Calls int64 `json:"calls"`
	// Fallbacks are decisions where the rule-based move was played because
	// the request failed or the answer was unusable.
	Fallbacks  int64 `json:"fallbacks"`
	Input      int64 `json:"input"`
	Output     int64 `json:"output"` // thinking included
	CacheRead  int64 `json:"cacheRead"`
	CacheWrite int64 `json:"cacheWrite"`
}

// Cost prices the usage at the model's rates; ok is false when the rates are
// not known. Cache writes cost 1.25 times input (the 5 minute cache).
func (u Usage) Cost(m Model) (dollars float64, ok bool) {
	if m.InputPerM == 0 || m.OutputPerM == 0 {
		return 0, false
	}
	cacheRead := m.CacheReadPerM
	if cacheRead == 0 {
		cacheRead = m.InputPerM / 10
	}
	return (float64(u.Input)*m.InputPerM + float64(u.CacheWrite)*m.InputPerM*1.25 +
		float64(u.CacheRead)*cacheRead + float64(u.Output)*m.OutputPerM) / 1e6, true
}

type usageCounters struct{ calls, fallbacks, input, output, cacheRead, cacheWrite atomic.Int64 }

// Usage totals every request this player has made.
func (l *LLM) Usage() Usage {
	u := &l.usage
	return Usage{
		Calls: u.calls.Load(), Fallbacks: u.fallbacks.Load(), Input: u.input.Load(), Output: u.output.Load(),
		CacheRead: u.cacheRead.Load(), CacheWrite: u.cacheWrite.Load(),
	}
}

// The rules never change between requests, so they go in the system prompt
// where they are cached. The terrain table is generated from the engine so it
// cannot drift from the rules.
var systemPrompt = buildSystemPrompt()

func buildSystemPrompt() string {
	var table strings.Builder
	for _, t := range engine.MonsterTypes() {
		strong, weak := engine.TypeTerrain(t)
		fmt.Fprintf(&table, "- %s: strong on %s; weak on %s\n", t, listOr(strong), listOr(weak))
	}
	text := strings.Replace(systemPromptText, "{{TERRAIN}}", strings.TrimRight(table.String(), "\n"), 1)
	return strings.Replace(text, "{{SWING}}", fmt.Sprint(engine.TerrainSwing), 1)
}

func listOr(list []string) string {
	if len(list) == 0 {
		return "nothing"
	}
	return strings.Join(list, ", ")
}

const systemPromptText = `You are playing a tactical card duel on a square grid, as one of the duelists. You are a strong, careful, decisive player. Each request shows you the current position and a numbered list of every legal action. You choose exactly one action per request; after it is played you are asked again with the new position, until you choose to end your turn.

HOW TO READ EACH REQUEST
- SITUATION: round, LP totals, your summoning stars and card plays left.
- MAP: the board drawn as a grid, north at the top. @ME is your leader, @E<seat> an enemy leader, Y<id> your cards, E<id> enemy cards, A<id> ally cards. Empty squares show their terrain.
- DUELISTS: every leader's LP, hand and deck size, and graveyard (cards that have been destroyed or used: this tells you what the enemy has already lost and spent).
- CARDS ON THE FIELD: every card with its current ATK/DEF on its own square (terrain already included), how far it moves, and what threatens it.
- YOUR HAND and the fusions you can make.
- THREATS AND CHANCES: what can hit your leader next turn, which direct attacks and winning battles you have right now.
- RULE-BASED ADVICE: the top picks of a simple scoring engine. It is reliable about obvious safety and easy wins; it does not plan ahead. Follow it unless you have a concrete reason to do better.
- LEGAL ACTIONS: each with notes in [brackets] computed from the visible board: battle results (WIN / LOSE / TRADE / BAD / GAMBLE), LP after, risks at the destination, terrain strength. Trust these notes; they are exact for visible cards. They cannot see face-down enemy cards, traps or most special abilities.

RULES
- Each duelist has a deck leader on the board and life points (LP), starting at 4000. A duelist at 0 LP is out; the last team standing wins. If the round limit is reached, the team with more total LP wins. An empty deck is not a loss.
- Coordinates are (x, y): x grows to the east, y grows to the north. Distance is counted in orthogonal steps (no diagonal moves).
- At the start of each turn you draw up to 5 cards in hand and gain 3 summoning stars (up to 12). Unspent stars carry over.
- On your turn you may play ONE card from your hand onto one of the 8 squares around your own leader (diagonals included). A monster costs its level in stars; spells and traps are free. Cards arrive face down. A monster arrives in attack position and may act in the same turn it is played.
- Playing a card onto one of your own monsters combines them instead: a power-up spell equips it, and two monsters with a recipe fuse into a stronger monster (listed under "Fusions you can make" and in the action notes). Moving one of your monsters onto another of yours fuses them the same way.
- Every card you control gets ONE order per turn: move (which includes attacking), switch battle position, or flip face up. Your leader may also step one orthogonal square once per turn. You end your turn explicitly.
- Movement: one orthogonal square, or up to 2 for a face-up monster standing on terrain that favours it. A face-down monster moves only 1. Monsters cannot pass through occupied squares. Moving out of defense position puts the monster in attack position.
- Battle: moving a monster onto an enemy monster attacks it. The battle uses the terrain of the defender's square for both monsters. Face-down cards are revealed by the battle.
  * Attack vs attack position: the lower ATK is destroyed and its owner loses the difference in LP. A tie destroys both, no LP lost.
  * Attack vs defense position: if your ATK is higher than its DEF the defender is destroyed and nobody loses LP; if lower, nothing is destroyed and YOU lose the difference; if equal, nothing happens.
  * The winner of a battle moves onto the defender's square.
- Direct attack: moving a monster onto an enemy LEADER deals the monster's full ATK as LP damage. This is the main way to win.
- Terrain changes a monster's ATK and DEF by {{SWING}} (plus where it is strong, minus where it is weak) and doubles the movement of face-up monsters on terrain they are strong on. Crush terrain destroys any non-immortal monster with 1500+ base ATK that enters it. Labyrinth squares cannot be entered or played on. Monster types:
{{TERRAIN}}
- Spells: flip a face-down spell on your turn to activate it. A spell the enemy revealed is activated by moving it, where it lands. Power-ups are used by moving them (or playing them from the hand) onto your monster.
- Traps stay face down and spring by themselves: most when an enemy monster ends a step on one of the 4 squares directly north, south, east or west of them (not diagonals), others when an enemy attacks. Any unknown face-down enemy card could be a trap, a spell, or a monster. A face-up trap is disarmed and stays put (except permanent ones like Mirror Wall). A monster moving onto a face-up enemy spell or trap destroys it. Your spells and traps may also move onto an enemy spell or trap to destroy it, but one moved onto a face-down enemy monster is destroyed instead.
- Your leader may step onto one of your own cards: that card is destroyed (eaten).
- At most 5 monsters per duelist on the field (a team shares the total) and 5 spell/trap cards per duelist.

HOW TO WIN: PRIORITIES, IN ORDER, EVERY DECISION
1. If an action notes THIS KNOCKS THEM OUT, or your direct attacks add up to the enemy's LP, take it now.
2. If THREATS marks your leader LETHAL or SEVERE ("YOUR LEADER IS IN DANGER"), deal with it before anything else: step your leader to a SAFE square (often the simplest and cheapest answer; eating one of your own weak cards to get there is worth it), destroy the attacker with a WIN battle, or put a monster on the square between them. Losing most of your LP to a single direct attack is the worst thing that can happen to you short of losing. Do not summon onto, or move a monster away from, the square your leader needs to escape. Never end your turn with an action note saying WARNING about your leader if any action removes the danger.
3. Take battles marked WIN, best first: the biggest LP damage, or removing a monster that threatens your leader or your strongest monster. Prefer a WIN with no "afterwards ... can hit it there" warning.
4. Never choose LOSE or BAD battles unless it is the only way to stop a lethal threat. TRADE (both destroyed) is fine when their monster is the bigger threat or when you lead on LP. GAMBLE on face-down cards only with a strong monster (about 1800+ ATK), never with your only defender, and accept that it may be a trap. NEVER gamble, or take any battle, whose note says it could KNOCK YOU OUT: at low LP, survive first.
5. Build your field: play a card every turn if you can. Prefer fusions (they make much stronger monsters), then your strongest affordable monster, on a square where its terrain is strong and nothing notes RISK. Save stars for a big monster next turn only if what you can afford now is weak and the board is safe. Lay traps on squares the enemy must walk through toward your leader. Power-ups go on your best attacker.
6. Advance monsters toward the enemy leader along terrain that favours them, keeping them out of reach of stronger enemies (avoid moves marked RISK). A monster that can attack the enemy leader next turn forces them to react.
7. Defend sensibly: when a monster is THREATENED and cannot escape or win, switch it to defense if its DEF holds; keep at least one monster near your leader when enemy monsters are within 3 squares. Defense position also stops LP damage when your monster is destroyed.
8. Keep your leader away from enemy monsters, but your leader's 8 surrounding squares are where your cards appear: stepping it forward lets new monsters land closer to the enemy, worthwhile when the danger there is small.
9. Before ending your turn, check that every card that can usefully act has done so: unflipped useful spells, monsters that can advance safely, an unused card play. End the turn only when nothing left helps (or every remaining option is risky).

THINKING ABOUT THE OPPONENT
- Count their hand and stars: they can play one card next turn, and a monster up to their star count.
- Their graveyard shows what they have already used; a face-down card they just played next to their leader is most likely a monster or a trap protecting it.
- Visible enemy monsters move 1 square, or 2 on terrain that favours them. Reaching your leader needs only to step onto its square.
- Your LP is your life: every direct attack you allow and every battle you lose costs it. Below about 1500 LP play to survive: keep the leader out of reach, defend, and only take battles you are sure to win.
- When you lead on LP, play safer: trade, defend, deny them direct attacks. When you trail late in the duel, take more risks.

Answer with the number of the action you choose and one short sentence, in character as a confident duelist, about why.`

var decisionSchema = map[string]any{
	"type": "object",
	"properties": map[string]any{
		"action":  map[string]any{"type": "integer", "description": "The number of the chosen action."},
		"comment": map[string]any{"type": "string", "description": "One short sentence said aloud to the table."},
	},
	"required":             []string{"action", "comment"},
	"additionalProperties": false,
}

func (l *LLM) Choose(ctx context.Context, o Observation) Decision {
	fallback := l.fallback.Choose(ctx, o)
	if len(o.Legal) <= 1 {
		return fallback
	}
	// The rule-based move, with why it was played instead, for administrators.
	fallBack := func(why string) Decision {
		l.usage.fallbacks.Add(1)
		d := fallback
		d.Thought = why + " Played the rule-based move instead."
		return d
	}

	ctx, cancel := context.WithTimeout(ctx, l.Timeout)
	defer cancel()

	// Summaries of the model's reasoning are shown to administrators.
	thinking := anthropic.ThinkingConfigAdaptiveParam{Display: anthropic.ThinkingConfigAdaptiveDisplaySummarized}
	resp, err := l.client.Messages.New(ctx, anthropic.MessageNewParams{
		Model:     anthropic.Model(l.model),
		MaxTokens: 4000,
		Thinking:  anthropic.ThinkingConfigParamUnion{OfAdaptive: &thinking},
		System: []anthropic.TextBlockParam{{
			Text:         systemPrompt,
			CacheControl: anthropic.NewCacheControlEphemeralParam(),
		}},
		OutputConfig: anthropic.OutputConfigParam{
			Effort: effortFor(l.model),
			Format: anthropic.JSONOutputFormatParam{Schema: decisionSchema},
		},
		Messages: []anthropic.MessageParam{
			anthropic.NewUserMessage(anthropic.NewTextBlock(Describe(o))),
		},
	})
	l.usage.calls.Add(1)
	if err == nil {
		u := resp.Usage
		l.usage.input.Add(u.InputTokens)
		l.usage.output.Add(u.OutputTokens)
		l.usage.cacheRead.Add(u.CacheReadInputTokens)
		l.usage.cacheWrite.Add(u.CacheCreationInputTokens)
	}
	if err != nil {
		log.Printf("llm bot: %v (playing the fallback move)", err)
		return fallBack(fmt.Sprintf("The request failed: %v.", err))
	}
	if resp.StopReason != anthropic.StopReasonEndTurn {
		log.Printf("llm bot: stopped with %q (playing the fallback move)", resp.StopReason)
		return fallBack(fmt.Sprintf("The model stopped with %q.", resp.StopReason))
	}

	var thought []string
	for _, block := range resp.Content {
		if t, ok := block.AsAny().(anthropic.ThinkingBlock); ok && strings.TrimSpace(t.Thinking) != "" {
			thought = append(thought, strings.TrimSpace(t.Thinking))
		}
	}
	for _, block := range resp.Content {
		text, ok := block.AsAny().(anthropic.TextBlock)
		if !ok {
			continue
		}
		var answer struct {
			Action  *int   `json:"action"`
			Comment string `json:"comment"`
		}
		if err := json.Unmarshal([]byte(text.Text), &answer); err != nil || answer.Action == nil {
			continue
		}
		if *answer.Action < 0 || *answer.Action >= len(o.Legal) {
			log.Printf("llm bot: chose action %d of %d (playing the fallback move)", *answer.Action, len(o.Legal))
			return fallBack(fmt.Sprintf("It chose action %d, which is not on the list.", *answer.Action))
		}
		// At low effort the model sometimes answers without thinking; say so,
		// so every move still shows up for administrators.
		why := strings.Join(thought, "\n\n")
		if why == "" {
			why = "(answered without thinking)"
		}
		return Decision{Index: *answer.Action, Comment: strings.TrimSpace(answer.Comment), Thought: why}
	}
	return fallBack("Its answer could not be read.")
}
