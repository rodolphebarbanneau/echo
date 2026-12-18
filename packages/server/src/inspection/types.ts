import {
  InspectionDiagnostic,
  type EnvironmentId,
  type ProjectId,
  type SpaceId,
} from "@echo/contracts";
import * as Schema from "effect/Schema";

export type { InspectionDiagnostic };

export type InspectionStatus =
  | "available"
  | "absent"
  | "not_associated"
  | "inaccessible"
  | "unverifiable";

export interface InspectionPage {
  readonly status: InspectionStatus;
  readonly items: readonly unknown[];
  readonly nextCursor?: string;
  readonly reason?: string;
  readonly diagnostic?: InspectionDiagnostic;
  readonly partial?: boolean;
}

export interface InspectionProject {
  readonly name: string;
  readonly workspaceRoot: string;
  readonly repositoryIdentity: unknown;
  readonly trackedFolders?: readonly { readonly path: string }[];
}

export interface InspectionContext {
  readonly spaceId: SpaceId;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly project: InspectionProject;
  readonly limit: number;
  readonly cursor?: string;
  readonly pullRequestNumber?: number;
  readonly repository?: string;
  readonly host?: string;
  readonly shared: boolean;
  readonly canReadThread: (threadId: string) => boolean;
  readonly rpc: <T>(
    method: string,
    payload: unknown,
    options?: { stream?: boolean; firstChunkOnly?: boolean },
  ) => Promise<T>;
  readonly readThread: (threadId: string) => Promise<unknown>;
}

export interface InspectionSource {
  readonly project: InspectionProject;
  readonly createdAt: string;
  readonly checkFileSupport: () => Promise<void>;
  readonly fileSupportError?: InspectionError;
  readonly ensureCurrent: () => void;
  readonly rpc: InspectionContext["rpc"];
  readonly readThread: InspectionContext["readThread"];
  readonly readFile: (relativePath: string) => Promise<string>;
}

export class InspectionError extends Schema.TaggedError<InspectionError>()("InspectionError", {
  status: Schema.Literals(["absent", "not_associated", "inaccessible", "unverifiable"]),
  message: Schema.String,
  diagnostic: Schema.optionalKey(InspectionDiagnostic),
}) {
  static fromStatus(
    status: Exclude<InspectionStatus, "available">,
    message: string,
    diagnostic?: InspectionDiagnostic,
  ) {
    return new InspectionError({ status, message, ...(diagnostic && { diagnostic }) });
  }
}

export const isInspectionError = Schema.is(InspectionError);
