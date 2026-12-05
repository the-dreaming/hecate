package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"

	"github.com/the-dreaming/go-llama/pkg/llamacpp/store"

	"github.com/the-dreaming/lucien/config"
	"github.com/the-dreaming/lucien/model"
)

const decisionContextSize = 1024

type request struct {
	Operation string         `json:"operation"`
	Text      string         `json:"text"`
	Models    []catalogModel `json:"models"`
}

type response struct {
	Tier            string         `json:"tier,omitempty"`
	HighImpact      *bool          `json:"highImpact,omitempty"`
	Recommendations map[string]int `json:"recommendations,omitempty"`
	Error           string         `json:"error,omitempty"`
}

func handleRequest(ctx context.Context, engine model.Decider, input request) response {
	switch input.Operation {
	case "", "route":
		return decide(ctx, engine, input.Text)
	case "recommend":
		recommendations, err := recommendModels(ctx, engine, input.Models)
		if err != nil {
			return response{Error: err.Error()}
		}
		return response{Recommendations: recommendations}
	default:
		return response{Error: "unknown helper operation"}
	}
}

var routingQuestions = []model.DecisionQuestion{
	{
		ID: "impact", Type: model.DecisionBoolean,
		Instructions: "Does the request ask to carry out or investigate a high-impact task involving production systems, access control, sensitive data, or money, rather than merely discussing a topic?",
	},
	{
		ID: "tier", Type: model.DecisionChoice,
		Instructions: "How much work does the user's request require to complete well?",
		Options: []model.DecisionOption{
			{Key: "quick", Description: "A greeting, simple factual answer, short translation, or straightforward text edit"},
			{Key: "balanced", Description: "A standard implementation, explanation, or focused fix that requires some analysis"},
			{Key: "deep", Description: "A complex multi-step investigation, architectural change, or difficult task requiring extensive reasoning and verification"},
		},
	},
}

func decide(ctx context.Context, engine model.Decider, text string) response {
	result, err := engine.Decide(ctx, model.DecisionRequest{State: text, Questions: routingQuestions})
	if err != nil {
		for cause := err; cause != nil; cause = errors.Unwrap(cause) {
			if cause.Error() == fmt.Sprintf("decision input exceeds %d token budget", decisionContextSize) {
				return response{Error: "input_too_long"}
			}
		}
		return response{Error: "Hecate could not classify the request"}
	}
	if len(result.Answers) != 2 || result.Answers[0].QuestionID != "impact" || result.Answers[1].QuestionID != "tier" {
		return response{Error: "unexpected decision result"}
	}
	highImpact := result.Answers[0].Choice == "true"
	if !highImpact && result.Answers[0].Choice != "false" {
		return response{Error: "invalid impact decision"}
	}
	return response{HighImpact: &highImpact, Tier: result.Answers[1].Choice}
}

func verifyCachedModel(directory string, cfg config.DecisionConfig) error {
	client, err := store.NewClient()
	if err != nil {
		return err
	}
	name, err := client.GetDestPath(cfg.URI)
	if err != nil {
		return err
	}
	file, err := os.Open(filepath.Join(directory, name))
	if err != nil {
		return err
	}
	defer file.Close()
	digest := sha256.New()
	if _, err := io.Copy(digest, file); err != nil {
		return err
	}
	if hex.EncodeToString(digest.Sum(nil)) != cfg.SHA256 {
		return errors.New("invalid Laya model checksum")
	}
	return nil
}

func main() {
	allowDownload := len(os.Args) == 3 && os.Args[2] == "--allow-download"
	if len(os.Args) != 2 && !allowDownload {
		fmt.Fprintln(os.Stderr, "usage: hecate-decider <model-cache-directory> [--allow-download]")
		os.Exit(2)
	}
	directory := os.Args[1]
	cfg := config.DefaultDecisionConfig()
	cfg.ContextSize = decisionContextSize
	if allowDownload {
		if err := prepareCachedModel(context.Background(), directory, http.DefaultClient); err != nil {
			fmt.Fprintln(os.Stderr, "Laya model download failed:", err)
			os.Exit(1)
		}
	}
	if !allowDownload {
		if err := verifyCachedModel(directory, cfg); err != nil {
			fmt.Fprintln(os.Stderr, "Laya model cache is not ready:", err)
			os.Exit(1)
		}
	}
	engine, err := model.NewLayaDeciderWithConfig(context.Background(), directory, cfg)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	defer engine.Close()
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 4096), 1024*1024)
	encoder := json.NewEncoder(os.Stdout)
	for scanner.Scan() {
		var input request
		if err := json.Unmarshal(scanner.Bytes(), &input); err != nil {
			_ = encoder.Encode(response{Error: err.Error()})
			continue
		}
		if err := encoder.Encode(handleRequest(context.Background(), engine, input)); err != nil {
			return
		}
	}
	if err := scanner.Err(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
