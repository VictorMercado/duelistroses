package game

import "sort"

// voiceBannedMessage goes with the empty voice roster that takes someone out of
// voice chat, so their browser leaves it rather than trying again.
const voiceBannedMessage = "The host has turned voice chat off for you"

// PersonInfo is someone connected to a room, for its list of people: the
// players in their seats and everyone watching, with what the host allows them.
type PersonInfo struct {
	// Cid tells two connections of one user apart (a phone and a display).
	Cid    int    `json:"cid"`
	UserID string `json:"userId"`
	Name   string `json:"name"`
	// Seat is the seat they play in, or -1 for a spectator.
	Seat    int  `json:"seat"`
	Host    bool `json:"host,omitempty"`
	Guest   bool `json:"guest,omitempty"`
	Display bool `json:"display,omitempty"` // the room's arena display, not a person as such
	InVoice bool `json:"inVoice,omitempty"`
	// What the host has taken from them.
	ChatMuted   bool `json:"chatMuted,omitempty"`
	VoiceBanned bool `json:"voiceBanned,omitempty"`
}

// people lists everyone connected: players by seat, then spectators by name.
func (r *Room) people() []PersonInfo {
	out := []PersonInfo{}
	for c := range r.clients {
		out = append(out, PersonInfo{
			Cid: c.id, UserID: c.User.ID, Name: c.User.Name, Seat: c.seat,
			Host: c.User.ID == r.hostID, Guest: c.User.Guest, Display: c.watch.Display, InVoice: c.voice,
			ChatMuted: r.chatMuted[c.User.ID], VoiceBanned: r.voiceBanned[c.User.ID],
		})
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if (a.Seat < 0) != (b.Seat < 0) {
			return a.Seat >= 0
		}
		if a.Seat != b.Seat {
			return a.Seat < b.Seat
		}
		if a.Name != b.Name {
			return a.Name < b.Name
		}
		return a.Cid < b.Cid
	})
	return out
}

// setPermission is the host's say over someone else in the room:
//
//   - "chat": on mutes their text chat.
//   - "voice": on keeps them out of voice chat (and cuts them off if in it).
//   - "stand": moves a seated player to the spectators, before the duel.
//   - "host": hands the room to them.
//   - "kick": removes them from the room for good; a player only before the duel.
func (r *Room) setPermission(c *Client, userID, op string, on bool) {
	if c.User.ID != r.hostID {
		r.refuse(c, "Only the host can do that")
		return
	}
	if userID == "" || userID == c.User.ID {
		return
	}
	var theirs []*Client
	for other := range r.clients {
		if other.User.ID == userID {
			theirs = append(theirs, other)
		}
	}
	seated := false
	for _, s := range r.slots {
		seated = seated || (s.Kind == KindHuman && s.UserID == userID)
	}
	switch op {
	case "chat":
		r.chatMuted[userID] = on
	case "voice":
		r.voiceBanned[userID] = on
		if on {
			for _, other := range theirs {
				if other.voice {
					other.voice, other.voiceRoster = false, ""
					other.send(r.encode(Outgoing{T: "voice", Cid: other.id, Peers: []VoicePeer{}, Message: voiceBannedMessage}))
				}
			}
		}
	case "stand":
		if !r.inLobby(c, true) {
			return
		}
		for _, s := range r.slots {
			if s.Kind == KindHuman && s.UserID == userID {
				r.openSeat(s)
			}
		}
		for _, other := range theirs {
			if other.seat >= 0 {
				other.seat = -1
				r.welcome(other)
			}
		}
	case "host":
		if len(theirs) == 0 {
			r.refuse(c, "They are not in the room")
			return
		}
		r.hostID = userID
	case "kick":
		if seated && r.game != nil {
			r.refuse(c, "A player cannot be removed once the duel has started")
			return
		}
		r.banned[userID] = true
		for _, s := range r.slots {
			if s.Kind == KindHuman && s.UserID == userID {
				r.openSeat(s)
			}
		}
		for _, other := range theirs {
			other.kick(4410, "The host removed you from the room")
		}
	default:
		return
	}
	r.sendVoiceRosters()
	r.refreshInfo()
	r.broadcastRoom()
}
