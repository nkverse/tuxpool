// Copyright (c) Meta Platforms, Inc. and affiliates.

import type { FormEvent } from "react";
import { useState } from "react";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Center } from "@astryxdesign/core/Center";
import { FormLayout } from "@astryxdesign/core/FormLayout";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useAnnounce } from "@astryxdesign/core/hooks";
import { ServerStackIcon } from "@heroicons/react/24/outline";

import { logIn } from "./session.ts";

const UNREACHABLE = "Could not reach the pool. Try again.";

interface LoginScreenProps {
  /** Set when an authenticated session ended; shown as a banner on the card. */
  notice: string | null;
  onSignedIn: () => void;
  onDismissNotice: () => void;
}

export function LoginScreen({ notice, onSignedIn, onDismissNotice }: LoginScreenProps) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isTokenMissing, setIsTokenMissing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const announce = useAnnounce();

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) return;

    if (token === "") {
      setIsTokenMissing(true);
      announce("Enter the pool token.", "assertive");
      return;
    }

    setIsSubmitting(true);
    setError(null);
    setIsTokenMissing(false);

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
      setIsSubmitting(false);
    }
  }

  return (
    <Center axis="both" width="100%" minHeight="100%">
      <VStack gap={4} hAlign="center" width="100%" maxWidth={400}>
        {/* Logo */}
        <VStack gap={2} hAlign="center">
          <Icon icon={ServerStackIcon} size="lg" />
          <Text type="body" weight="bold" size="lg">
            Tuxpool
          </Text>
        </VStack>

        {/* Card */}
        <Card padding={8} width="100%" data-testid="login-card">
          <VStack gap={4} hAlign="stretch">
            <VStack gap={1} hAlign="center">
              <Heading level={2} accessibilityLevel={1}>
                Log in
              </Heading>
              <Text type="body" color="secondary" size="sm">
                Enter the pool token to open the cockpit.
              </Text>
            </VStack>

            {notice !== null && (
              <Banner
                status="info"
                title={notice}
                container="card"
                isDismissable
                onDismiss={onDismissNotice}
              />
            )}

            {error !== null && (
              <Banner
                status="error"
                title={error}
                container="card"
                data-testid="login-error"
              />
            )}

            <form onSubmit={handleSubmit}>
              <FormLayout>
                <TextInput
                  label="Pool token"
                  type="password"
                  value={token}
                  onChange={value => {
                    setToken(value);
                    setIsTokenMissing(false);
                    setError(null);
                  }}
                  size="lg"
                  hasAutoFocus
                  htmlName="pool-token"
                  autoComplete="current-password"
                  status={
                    isTokenMissing
                      ? { type: "error", message: "Enter the pool token." }
                      : undefined
                  }
                  data-testid="login-token"
                />
                <Button
                  label="Log in"
                  type="submit"
                  variant="primary"
                  size="lg"
                  isLoading={isSubmitting}
                  data-testid="login-submit"
                />
              </FormLayout>
            </form>
          </VStack>
        </Card>
      </VStack>
    </Center>
  );
}
