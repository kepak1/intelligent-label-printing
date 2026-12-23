//go:build !windows

package main

import "testing"

func TestMediaKeyword(t *testing.T) {
	for _, ok := range []string{"A4", "w288h432", "Custom.289.13x430.87", "Custom.102x40mm", "100x150mm.Borderless", "na_index-4x6_4x6in", "C_DC07_05"} {
		if !reMedia.MatchString(ok) {
			t.Errorf("%q should be accepted", ok)
		}
	}
	for _, bad := range []string{"A4 job-priority=100", "A4,B5", "A4\n", "a=b", ""} {
		if reMedia.MatchString(bad) {
			t.Errorf("%q should be refused", bad)
		}
	}
}
