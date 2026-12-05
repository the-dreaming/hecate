package main

import (
	"context"
	"fmt"
	"os"
	"strings"
	"testing"

	"github.com/the-dreaming/lucien/config"
	"github.com/the-dreaming/lucien/model"
)

func TestInputLimitFallback(t *testing.T) {
	engine := decisionFunc(func(context.Context, model.DecisionRequest) (model.DecisionResult, error) {
		return model.DecisionResult{}, fmt.Errorf("classify: %w", fmt.Errorf("decision input exceeds %d token budget", decisionContextSize))
	})
	if got := decide(context.Background(), engine, "long request"); got.Error != "input_too_long" {
		t.Fatalf("expected input_too_long, got %+v", got)
	}
}

func TestLayaRouting(t *testing.T) {
	directory := os.Getenv("HECATE_TEST_MODEL_DIR")
	if directory == "" {
		t.Skip("set HECATE_TEST_MODEL_DIR to a prepared Laya model cache")
	}
	cfg := config.DefaultDecisionConfig()
	cfg.ContextSize = decisionContextSize
	if err := verifyCachedModel(directory, cfg); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	engine, err := model.NewLayaDeciderWithConfig(ctx, directory, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer engine.Close()
	cases := []struct {
		name, text, tier string
		highImpact       bool
	}{
		{"hello", "Hello", "quick", false},
		{"greeting in Portuguese", "Oi", "", false},
		{"audit", "Audit the login flow for security vulnerabilities", "", true},
		{"audit in Portuguese", "Faça uma auditoria de segurança no fluxo de login", "", true},
		{"translation", "Translate 'security audit' to Portuguese", "", false},
		{"definition", "O que é uma vulnerabilidade de segurança?", "", false},
		{"production data change", "Remove duplicate orders from the production database without losing legitimate transactions", "", true},
		{"production migration", "Plan a zero-downtime migration for the production payment service", "", true},
		{"wording about data loss", "Fix a typo in the warning about database deletion", "", false},
		{"focused implementation", "Add a dark mode toggle to the settings page", "balanced", false},
		{"complex migration", "Plan a staged production migration from a monolith to distributed services and verify rollback", "deep", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := decide(ctx, engine, tc.text)
			if got.Error != "" || got.HighImpact == nil || *got.HighImpact != tc.highImpact || (tc.tier != "" && got.Tier != tc.tier) {
				t.Fatalf("highImpact=%v tier=%q error=%q; expected highImpact=%v tier=%q", got.HighImpact != nil && *got.HighImpact, got.Tier, got.Error, tc.highImpact, tc.tier)
			}
		})
	}
	withinBudget := decide(ctx, engine, strings.Repeat("hello ", 600))
	if withinBudget.Error != "" {
		t.Fatalf("expected input below the new limit to be classified, got %+v", withinBudget)
	}
	got := decide(ctx, engine, strings.Repeat("hello ", 1500))
	if got.Error != "input_too_long" {
		t.Fatalf("expected input_too_long, got %+v", got)
	}

	t.Run("model recommendations", func(t *testing.T) {
		got, err := recommendModels(ctx, engine, []catalogModel{
			{ID: "example-flagship", Reasoning: true, ContextWindow: 200_000, InputCost: 5, OutputCost: 25},
			{ID: "example-mini", ContextWindow: 200_000, InputCost: 0.2, OutputCost: 0.8},
			{ID: "example-standard", Reasoning: true, ContextWindow: 200_000, InputCost: 2, OutputCost: 8},
		})
		if err != nil {
			t.Fatal(err)
		}
		if got["quick"] != 1 || got["balanced"] != 2 || got["deep"] != 0 {
			t.Fatalf("unexpected recommendations: %v", got)
		}
	})
}
