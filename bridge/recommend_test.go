package main

import (
	"context"
	"reflect"
	"strings"
	"testing"

	"github.com/the-dreaming/lucien/model"
)

type decisionFunc func(context.Context, model.DecisionRequest) (model.DecisionResult, error)

func (decide decisionFunc) Decide(ctx context.Context, request model.DecisionRequest) (model.DecisionResult, error) {
	return decide(ctx, request)
}

func TestRecommendationUsesHighestHecateScorePerTier(t *testing.T) {
	candidates := []catalogModel{{ID: "second"}, {ID: "first"}, {ID: "third"}}
	scores := map[string][]float64{
		"first": {0.60, 0.25, 0.15}, "second": {0.40, 0.50, 0.10}, "third": {0.25, 0.35, 0.40},
	}
	engine := decisionFunc(func(_ context.Context, request model.DecisionRequest) (model.DecisionResult, error) {
		name, _, _ := strings.Cut(request.State, ".")
		return model.DecisionResult{Answers: []model.DecisionAnswer{{QuestionID: request.Questions[0].ID, Probabilities: scores[name]}}}, nil
	})
	got, err := recommendModels(context.Background(), engine, candidates)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]int{"quick": 1, "balanced": 0, "deep": 2}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("recommendations = %v, want %v", got, want)
	}
}

func TestRecommendationRejectsMissingRoleScores(t *testing.T) {
	engine := decisionFunc(func(_ context.Context, request model.DecisionRequest) (model.DecisionResult, error) {
		return model.DecisionResult{Answers: []model.DecisionAnswer{{QuestionID: request.Questions[0].ID, Probabilities: []float64{1}}}}, nil
	})
	if _, err := recommendModels(context.Background(), engine, []catalogModel{{ID: "small"}, {ID: "large"}}); err == nil {
		t.Fatal("expected an error for incomplete role scores")
	}
}
