// Copyright (c) Meta Platforms, Inc. and affiliates.

import type { FormEvent } from "react";
import { useState } from "react";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Heading } from "@astryxdesign/core/Heading";
import { VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useAnnounce } from "@astryxdesign/core/hooks";

import { logIn } from "./session";

const UNREACHABLE = "Could not reach the pool. Try again.";

interface LoginScreenProps {
  /** Set when an authenticated session ended; shown as a banner on the card. */
  notice: string | null;
  onSignedIn: () => void;
}

export function LoginScreen({ notice, onSignedIn }: LoginScreenProps) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const announce = useAnnounce();

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) return;

    if (token === "") {
      setError("Enter the pool token.");
      announce("Enter the pool token.", "assertive");
      return;
    }

    setIsSubmitting(true);
    setError(null);

    // Start the request, then clear the field copy of the secret. The message
    // below never includes what was submitted.
    const pending = logIn(token);
    setToken("");

    try {
      const result = await pending;
      if (!result.ok) {
        setError(result.message);
        announce(result.message, "assertive");
        return;
      }
      onSignedIn();
    } catch {
      setError(UNREACHABLE);
      announce(UNREACHABLE, "assertive");
    } finally {
      setToken("");
      setIsSubmitting(false);
    }
  }

  return (
    <VStack gap={4} width="100%" maxWidth={420}>
      <VStack gap={2}>
        <Heading level={2}>Log in</Heading>
        <Text type="supporting">
          Enter the pool token to open the cockpit.
        </Text>
      </VStack>

      {notice !== null && (
        <Banner status="warning" title={notice} container="card" />
      )}

      <form onSubmit={handleSubmit}>
        <VStack gap={4}>
          <TextInput
            label="Pool token"
            type="password"
            value={token}
            onChange={setToken}
            isRequired
            hasAutoFocus
            autoComplete="off"
            status={
              error === null
                ? undefined
                : { type: "error", message: error }
            }
            data-testid="login-token"
          />
          <Button
            label="Log in"
            type="submit"
            variant="primary"
            isLoading={isSubmitting}
            data-testid="login-submit"
          />
        </VStack>
      </form>
    </VStack>
  );
}
