package uz.sarixgo.playupdates

import android.app.Activity
import com.google.android.play.core.appupdate.AppUpdateManager
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallState
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.ActivityResult
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SarixPlayUpdatesModule : Module() {
  companion object {
    private const val UPDATE_REQUEST_CODE = 17391
    private const val EVENT_STATE = "onPlayUpdateState"
  }

  private var appUpdateManager: AppUpdateManager? = null
  private var installListener: InstallStateUpdatedListener? = null
  private var pendingStartPromise: Promise? = null

  private fun getManager(): AppUpdateManager {
    val existing = appUpdateManager
    if (existing != null) return existing
    val context = appContext.reactContext
      ?: throw CodedException("ERR_NO_CONTEXT", "React context is not available", null)
    return AppUpdateManagerFactory.create(context).also { appUpdateManager = it }
  }

  private fun mapInstallStatus(status: Int): String = when (status) {
    InstallStatus.PENDING -> "pending"
    InstallStatus.DOWNLOADING -> "downloading"
    InstallStatus.DOWNLOADED -> "downloaded"
    InstallStatus.INSTALLING -> "installing"
    InstallStatus.INSTALLED -> "installed"
    InstallStatus.FAILED -> "failed"
    InstallStatus.CANCELED -> "canceled"
    else -> "unknown"
  }

  private fun registerInstallListener(manager: AppUpdateManager) {
    if (installListener != null) return
    val listener = InstallStateUpdatedListener { state: InstallState ->
      val statusCode = state.installStatus()
      val downloaded = state.bytesDownloaded()
      val total = state.totalBytesToDownload()
      val percent = if (total > 0L) {
        ((downloaded * 100L) / total).toInt().coerceIn(0, 100)
      } else if (statusCode == InstallStatus.DOWNLOADED || statusCode == InstallStatus.INSTALLED) {
        100
      } else {
        0
      }

      sendEvent(
        EVENT_STATE,
        mapOf(
          "status" to mapInstallStatus(statusCode),
          "statusCode" to statusCode,
          "bytesDownloaded" to downloaded.toDouble(),
          "totalBytesToDownload" to total.toDouble(),
          "percent" to percent,
          "installErrorCode" to state.installErrorCode()
        )
      )

      if (
        statusCode == InstallStatus.INSTALLED ||
        statusCode == InstallStatus.FAILED ||
        statusCode == InstallStatus.CANCELED
      ) {
        unregisterInstallListener()
      }
    }
    installListener = listener
    manager.registerListener(listener)
  }

  private fun unregisterInstallListener() {
    val listener = installListener ?: return
    installListener = null
    try {
      appUpdateManager?.unregisterListener(listener)
    } catch (_: Exception) {
      // Ignore unregister errors on teardown
    }
  }

  override fun definition() = ModuleDefinition {
    Name("SarixPlayUpdates")

    Events(EVENT_STATE)

    AsyncFunction("checkForUpdate") { promise: Promise ->
      try {
        val manager = getManager()
        manager.appUpdateInfo
          .addOnSuccessListener { info ->
            val availability = info.updateAvailability()
            val installStatus = info.installStatus()
            val alreadyDownloaded = installStatus == InstallStatus.DOWNLOADED
            val inProgress = availability == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS
            val isAvailable = availability == UpdateAvailability.UPDATE_AVAILABLE || inProgress || alreadyDownloaded

            promise.resolve(
              mapOf(
                "available" to isAvailable,
                "alreadyDownloaded" to alreadyDownloaded,
                "inProgress" to inProgress,
                "immediateAllowed" to info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE),
                "flexibleAllowed" to info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE),
                "availableVersionCode" to info.availableVersionCode(),
                "stalenessDays" to (info.clientVersionStalenessDays() ?: -1),
                "updatePriority" to info.updatePriority(),
                "installStatus" to mapInstallStatus(installStatus)
              )
            )
          }
          .addOnFailureListener { err ->
            // Common on sideloaded APKs, emulators without Play Store, or Huawei devices
            promise.resolve(
              mapOf(
                "available" to false,
                "alreadyDownloaded" to false,
                "inProgress" to false,
                "immediateAllowed" to false,
                "flexibleAllowed" to false,
                "availableVersionCode" to 0,
                "stalenessDays" to -1,
                "updatePriority" to 0,
                "installStatus" to "unknown",
                "unavailableReason" to (err.localizedMessage ?: "play_unavailable")
              )
            )
          }
      } catch (e: Exception) {
        promise.resolve(
          mapOf(
            "available" to false,
            "alreadyDownloaded" to false,
            "inProgress" to false,
            "immediateAllowed" to false,
            "flexibleAllowed" to false,
            "availableVersionCode" to 0,
            "stalenessDays" to -1,
            "updatePriority" to 0,
            "installStatus" to "unknown",
            "unavailableReason" to (e.localizedMessage ?: "play_error")
          )
        )
      }
    }

    AsyncFunction("startUpdate") { immediate: Boolean, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject(CodedException("ERR_NO_ACTIVITY", "Current activity is null", null))
        return@AsyncFunction
      }

      if (pendingStartPromise != null) {
        promise.reject(CodedException("ERR_IN_PROGRESS", "Update flow already running", null))
        return@AsyncFunction
      }

      try {
        val manager = getManager()
        manager.appUpdateInfo
          .addOnSuccessListener { info ->
            if (info.installStatus() == InstallStatus.DOWNLOADED) {
              promise.resolve("downloaded")
              return@addOnSuccessListener
            }

            val availability = info.updateAvailability()
            val canStart =
              availability == UpdateAvailability.UPDATE_AVAILABLE ||
              availability == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS

            if (!canStart) {
              promise.resolve("not_available")
              return@addOnSuccessListener
            }

            val chosenType = when {
              immediate && info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE) -> AppUpdateType.IMMEDIATE
              !immediate && info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE) -> AppUpdateType.FLEXIBLE
              info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE) -> AppUpdateType.IMMEDIATE
              info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE) -> AppUpdateType.FLEXIBLE
              else -> {
                promise.resolve("not_allowed")
                return@addOnSuccessListener
              }
            }

            if (chosenType == AppUpdateType.FLEXIBLE) {
              registerInstallListener(manager)
            }

            try {
              pendingStartPromise = promise
              val options = AppUpdateOptions.newBuilder(chosenType).build()
              @Suppress("DEPRECATION")
              val started = manager.startUpdateFlowForResult(
                info,
                activity,
                options,
                UPDATE_REQUEST_CODE
              )
              if (!started) {
                pendingStartPromise = null
                promise.resolve("not_started")
              }
            } catch (e: Exception) {
              pendingStartPromise = null
              unregisterInstallListener()
              promise.reject(CodedException("ERR_START_FAILED", e.localizedMessage ?: "Start failed", e))
            }
          }
          .addOnFailureListener { err ->
            promise.reject(CodedException("ERR_INFO_FAILED", err.localizedMessage ?: "Failed to query Play Store", err))
          }
      } catch (e: Exception) {
        promise.reject(CodedException("ERR_UNEXPECTED", e.localizedMessage ?: "Unexpected error", e))
      }
    }

    AsyncFunction("completeUpdate") { promise: Promise ->
      try {
        val manager = getManager()
        manager.completeUpdate()
          .addOnSuccessListener {
            unregisterInstallListener()
            promise.resolve(true)
          }
          .addOnFailureListener { err ->
            promise.reject(CodedException("ERR_COMPLETE_FAILED", err.localizedMessage ?: "Complete update failed", err))
          }
      } catch (e: Exception) {
        promise.reject(CodedException("ERR_COMPLETE_FAILED", e.localizedMessage ?: "Complete update failed", e))
      }
    }

    OnActivityResult { _, payload ->
      if (payload.requestCode != UPDATE_REQUEST_CODE) return@OnActivityResult
      val promise = pendingStartPromise
      pendingStartPromise = null
      if (promise == null) return@OnActivityResult

      when (payload.resultCode) {
        Activity.RESULT_OK -> promise.resolve("accepted")
        Activity.RESULT_CANCELED -> {
          unregisterInstallListener()
          promise.resolve("cancelled")
        }
        ActivityResult.RESULT_IN_APP_UPDATE_FAILED -> {
          unregisterInstallListener()
          promise.reject(CodedException("ERR_UPDATE_FAILED", "Google Play in-app update failed", null))
        }
        else -> {
          unregisterInstallListener()
          promise.resolve("unknown_${payload.resultCode}")
        }
      }
    }

    OnDestroy {
      pendingStartPromise = null
      unregisterInstallListener()
    }
  }
}
