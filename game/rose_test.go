package game

import "testing"

// A seat fights under its own rose when it has one; a computer player with
// none takes a teammate's, then its team's, avoiding the other side's.
func TestSeatRose(t *testing.T) {
	seats := func(roses ...string) *Room {
		r := &Room{}
		for i, rose := range roses {
			r.slots = append(r.slots, &slot{Index: i, Team: i % 2, rose: rose})
		}
		return r
	}
	cases := []struct {
		roses []string
		want  []string
	}{
		{[]string{"", ""}, []string{"red", "white"}},                                  // nobody chose: the team roses
		{[]string{"white", ""}, []string{"white", "red"}},                             // a White Rose player faces the Red Rose
		{[]string{"red", "red"}, []string{"red", "red"}},                              // a host's pick stands, even a mirror match
		{[]string{"green", "", "", ""}, []string{"green", "white", "green", "white"}}, // a partner flies its teammate's rose
		{[]string{"", "red"}, []string{"white", "red"}},                               // the team rose is taken: the other one
	}
	for _, c := range cases {
		r := seats(c.roses...)
		for i, s := range r.slots {
			if got := r.seatRose(s); got != c.want[i] {
				t.Errorf("roses %q: seat %d got %s, want %s", c.roses, i, got, c.want[i])
			}
		}
	}
}
