export interface FunctionDeclaration {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
  behavior?: 'BLOCKING' | 'NON_BLOCKING';
}

export type ToolBehaviorPreference = 'BLOCKING' | 'NON_BLOCKING';

export interface ToolDefinitionSpec {
  declaration: Omit<FunctionDeclaration, 'behavior'>;
  preferredBehavior: ToolBehaviorPreference;
  pack: string;
}

export interface ServerContent {
  modelTurn?: {
    parts?: Array<{
      text?: string;
      thought?: boolean;
      inlineData?: {
        mimeType?: string;
        data?: string;
      };
      inline_data?: {
        mime_type?: string;
        mimeType?: string;
        data?: string;
      };
    }>;
  };
  model_turn?: {
    parts?: Array<{
      text?: string;
      thought?: boolean;
      inlineData?: {
        mimeType?: string;
        data?: string;
      };
      inline_data?: {
        mime_type?: string;
        mimeType?: string;
        data?: string;
      };
    }>;
  };
  turnComplete?: boolean;
  turn_complete?: boolean;
  generationComplete?: boolean;
  generation_complete?: boolean;
  interrupted?: boolean;
  interactionStatus?: 'IN_PROGRESS' | 'IDLE';
  interaction_status?: 'IN_PROGRESS' | 'IDLE';
  inputTranscription?: {
    text?: string;
    finished?: boolean;
  };
  input_transcription?: {
    text?: string;
    finished?: boolean;
  };
  interimInputTranscription?: {
    text?: string;
  };
  interim_input_transcription?: {
    text?: string;
  };
  outputTranscription?: {
    text?: string;
    finished?: boolean;
  };
  output_transcription?: {
    text?: string;
    finished?: boolean;
  };
}

export interface ServerToolCall {
  functionCalls?: Array<{
    name: string;
    id: string;
    args?: Record<string, unknown>;
    arguments?: Record<string, unknown>;
  }>;
  function_calls?: Array<{
    name: string;
    id: string;
    args?: Record<string, unknown>;
    arguments?: Record<string, unknown>;
  }>;
}

export interface ServerMessage {
  setupComplete?: Record<string, unknown>;
  setup_complete?: Record<string, unknown>;
  serverContent?: ServerContent;
  server_content?: ServerContent;
  toolCall?: ServerToolCall;
  tool_call?: ServerToolCall;
  toolCallCancellation?: {
    ids?: string[];
  };
  tool_call_cancellation?: {
    ids?: string[];
  };
  sessionResumptionUpdate?: {
    newHandle?: string;
    new_handle?: string;
    handle?: string;
    resumable?: boolean;
  };
  session_resumption_update?: {
    newHandle?: string;
    new_handle?: string;
    handle?: string;
    resumable?: boolean;
  };
  goAway?: {
    timeLeft?: string;
    time_left?: string;
  };
  go_away?: {
    timeLeft?: string;
    time_left?: string;
  };
  usageMetadata?: {
    totalTokenCount?: number;
    cachedContentTokenCount?: number;
  };
}
