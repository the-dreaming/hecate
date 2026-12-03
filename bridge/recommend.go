package main

import (
	"context"
	"fmt"
	"math"
	"strconv"
	"strings"

	"github.com/the-dreaming/lucien/model"
)

type catalogModel struct {
	ID            string  `json:"id"`
	Reasoning     bool    `json:"reasoning"`
	ContextWindow int     `json:"contextWindow"`
	InputCost     float64 `json:"inputCost"`
	OutputCost    float64 `json:"outputCost"`
}

var modelRoleQuestion = model.DecisionQuestion{
	ID: "role", Type: model.DecisionChoice,
	Instructions: "What workload tier best fits the described AI model?",
	Options: []model.DecisionOption{
		{Key: "quick", Description: "Low-cost lightweight model for simple fast tasks"},
		{Key: "balanced", Description: "Midrange general-purpose model for everyday tasks"},
		{Key: "deep", Description: "High-capability reasoning model for demanding tasks"},
	},
}

func catalogCost(price float64) string {
	if price <= 0 {
		return "unknown"
	}
	return "$" + strconv.FormatFloat(price, 'g', 4, 64)
}

func describeCatalogModel(candidate catalogModel) string {
	name := strings.Join(strings.Fields(candidate.ID), " ")
	if runes := []rune(name); len(runes) > 100 {
		name = string(runes[:100])
	}
	reasoning := "No extended reasoning"
	if candidate.Reasoning {
		reasoning = "Supports extended reasoning"
	}
	return fmt.Sprintf("%s. Cost %s input and %s output per million tokens. %s. Context window %dk.",
		name, catalogCost(candidate.InputCost), catalogCost(candidate.OutputCost), reasoning, candidate.ContextWindow/1000)
}

func modelRoleScores(ctx context.Context, engine model.Decider, candidate catalogModel) ([]float64, error) {
	result, err := engine.Decide(ctx, model.DecisionRequest{
		State: describeCatalogModel(candidate), Questions: []model.DecisionQuestion{modelRoleQuestion},
	})
	if err != nil {
		return nil, err
	}
	if len(result.Answers) != 1 || result.Answers[0].QuestionID != modelRoleQuestion.ID ||
		len(result.Answers[0].Probabilities) != len(modelRoleQuestion.Options) {
		return nil, fmt.Errorf("Hecate did not score all model roles")
	}
	scores := result.Answers[0].Probabilities
	for _, score := range scores {
		if math.IsNaN(score) || score < 0 || score > 1 {
			return nil, fmt.Errorf("Hecate returned an invalid model role score")
		}
	}
	return scores, nil
}

func recommendModels(ctx context.Context, engine model.Decider, candidates []catalogModel) (map[string]int, error) {
	if len(candidates) == 0 {
		return nil, fmt.Errorf("no model candidates")
	}
	recommendations := make(map[string]int, len(modelRoleQuestion.Options))
	bestScores := make([]float64, len(modelRoleQuestion.Options))
	for index, candidate := range candidates {
		scores, err := modelRoleScores(ctx, engine, candidate)
		if err != nil {
			return nil, fmt.Errorf("assess model %q: %w", candidate.ID, err)
		}
		for tierIndex, score := range scores {
			if index == 0 || score > bestScores[tierIndex] {
				bestScores[tierIndex] = score
				recommendations[modelRoleQuestion.Options[tierIndex].Key] = index
			}
		}
	}
	return recommendations, nil
}
