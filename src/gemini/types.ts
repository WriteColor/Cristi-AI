export interface LiveSetupConfig {
  setup: {
    model: string;
    generationConfig?: {
      responseModalities?: ('AUDIO' | 'TEXT')[];
      speechConfig?: {
        voiceConfig?: {
          prebuiltVoiceConfig?: {
            voiceName: string;
          };
        };
      };
      temperature?: number;
      candidateCount?: number;
    };
    systemInstruction?: {
      parts: Array<{ text: string }>;
    };
    tools?: Array<{
      functionDeclarations?: FunctionDeclaration[];
    }>;
    inputAudioTranscription?: {
      mode?: 'smart' | 'verbatim';
    };
    outputAudioTranscription?: {
      mode?: 'smart' | 'verbatim';
    };
    enableAffectiveDialog?: boolean;
    contextWindowCompression?: {
      slidingWindow?: Record<string, unknown>;
    };
  };
}

export interface FunctionDeclaration {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
  behavior?: 'BLOCKING' | 'NON_BLOCKING';
}

export interface LiveRealtimeInput {
  realtimeInput: {
    mediaChunks?: Array<{
      mimeType: string;
      data: string; // base64
    }>;
    audio?: {
      mimeType: string;
      data: string;
    };
    video?: {
      mimeType: string;
      data: string;
    };
    text?: string;
    audioStreamEnd?: boolean;
  };
}

export interface LiveToolResponse {
  toolResponse: {
    functionResponses: Array<{
      id: string;
      name: string;
      response: {
        output?: Record<string, unknown>;
        error?: string;
      };
    }>;
  };
}

export interface ServerContent {
  modelTurn?: {
    parts?: Array<{
      text?: string;
      inlineData?: {
        mimeType: string;
        data: string; // base64
      };
      inline_data?: {
        mime_type?: string;
        mimeType?: string;
        data: string;
      };
    }>;
  };
  model_turn?: {
    parts?: Array<{
      text?: string;
      inlineData?: {
        mimeType: string;
        data: string;
      };
      inline_data?: {
        mime_type?: string;
        mimeType?: string;
        data: string;
      };
    }>;
  };
  turnComplete?: boolean;
  turn_complete?: boolean;
  interrupted?: boolean;
  inputTranscription?: {
    text: string;
  };
  input_transcription?: {
    text: string;
  };
  outputTranscription?: {
    text: string;
  };
  output_transcription?: {
    text: string;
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
    ids: string[];
  };
  interactionStatus?: 'IN_PROGRESS' | 'IDLE';
  interaction_status?: 'IN_PROGRESS' | 'IDLE';
  sessionResumptionUpdate?: {
    newHandle?: string;
    handle?: string;
    resumable?: boolean;
  };
  session_resumption_update?: {
    new_handle?: string;
    newHandle?: string;
    handle?: string;
    resumable?: boolean;
  };
  goAway?: {
    timeLeft?: string;
  };
  go_away?: {
    time_left?: string;
    timeLeft?: string;
  };
}