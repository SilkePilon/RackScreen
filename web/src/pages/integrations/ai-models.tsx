import { ExternalLinkIcon } from "lucide-react"

import { PageBody, PageIntro } from "@/components/page"
import { RestoreDefaults } from "@/components/restore-defaults"
import {
  NumberRow,
  RowSkeleton,
  Section,
  SecretRow,
  SettingsCard,
  SwitchRow,
  useEnabled,
} from "@/components/settings"
import { useDraft } from "@/lib/draft"

export default function AiModels() {
  const { ready } = useDraft()
  return (
    <PageBody>
      <RestoreDefaults page="/integrations/ai-models" />
      <PageIntro title="AI Models">
        Top language models from Artificial Analysis: leader dial, top 4, head-to-head comparison, best by category, and top 5 labs rotating on one screen.
      </PageIntro>
      {ready ? <Body /> : <RowSkeleton count={4} />}
    </PageBody>
  )
}

function Body() {
  const on = useEnabled("ai_models.enabled")
  return (
    <Section
      title="Artificial Analysis"
      action={
        <a
          href="https://artificialanalysis.ai/data-api/docs"
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-[13px] text-muted-foreground transition-colors hover:text-foreground"
        >
          Free API key <ExternalLinkIcon className="size-3" />
        </a>
      }
    >
      <SettingsCard>
        <SwitchRow id="ai_models.enabled" />
        <SecretRow id="ai_models.api_key" muted={!on} />
        <NumberRow id="ai_models.poll_secs" min={1800} unit="s" muted={!on} />
        <NumberRow id="ai_models.page_secs" min={4} unit="s" muted={!on} />
      </SettingsCard>
    </Section>
  )
}
