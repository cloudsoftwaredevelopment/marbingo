package ph.marbingo.core.net

import ph.marbingo.core.model.*
import retrofit2.Response
import okhttp3.MultipartBody
import okhttp3.RequestBody
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Headers
import retrofit2.http.Multipart
import retrofit2.http.Part
import retrofit2.http.PartMap
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Path
import retrofit2.http.Query

/** Retrofit interface for the endpoints the field app uses (docs/field-api.md). Paths are relative to the base URL. */
interface MarbingoApi {
    @POST("api/auth/login") suspend fun login(@Body body: LoginRequest): LoginResponse
    @POST("api/auth/sign-out") suspend fun signOut(@Body body: SignOutRequest): SignOutResponse
    @POST("api/auth/tablet-session") suspend fun reportTabletSession(@Body body: TabletSessionRequest): TabletSessionResponse
    @POST("api/auth/refresh") suspend fun refresh(@Body body: RefreshRequest): TokenPair
    @GET("api/auth/me") suspend fun me(): MeResponse
    @GET("api/settings") suspend fun settings(): SettingsDto

    /** Public. 200 with the newest published build, or 204 (body null) when nothing is published. */
    @GET("api/app/latest") suspend fun latestApp(): Response<AppUpdateDto>

    @GET("api/sync/pull") suspend fun pull(@Query("since") since: String?): SyncPullResponse
    @POST("api/orders/batch") suspend fun pushOrders(@Body body: OrderBatchRequest): OrderBatchResponse
    @POST("api/truck-sales/batch") suspend fun pushTruckSales(@Body body: TruckSaleBatchRequest): TruckSaleBatchResponse
    @POST("api/customers") suspend fun upsertCustomer(@Body body: CustomerInput): CustomerResponse
    @PUT("api/customers/{id}") suspend fun updateCustomerLocation(@Path("id") id: Int, @Body body: CustomerLocationInput): CustomerResponse

    @GET("api/settings/tracking-schedule") suspend fun trackingSchedule(): TrackingScheduleDto
    @POST("api/tracking/points") suspend fun postTrackingPoints(@Body body: TrackingPointsRequest): TrackingPointsResponse
    @POST("api/tracking/events") suspend fun postDeviceEvents(@Body body: DeviceEventsRequest): TrackingPointsResponse
    @POST("api/tracking/consent") suspend fun giveTrackingConsent(): ConsentResponse

    @POST("api/orders/{id}/cancel") suspend fun cancelOrder(@Path("id") id: Int, @Body body: CancelRequest): OrderResponse

    @POST("api/visits/batch") suspend fun pushVisits(@Body body: VisitBatchRequest): VisitBatchResponse
    /** One photo per request; [meta] carries clientUuid, takenAt, lat, lng, accuracy. Longer timeouts (see [ApiClient.UPLOAD_HEADER]). */
    @Multipart
    @Headers("${ApiClient.UPLOAD_HEADER}: 1")
    @POST("api/visits/{uuid}/photos")
    suspend fun uploadVisitPhoto(
        @Path("uuid") visitClientUuid: String,
        @Part photo: MultipartBody.Part,
        @PartMap meta: Map<String, @JvmSuppressWildcards RequestBody>,
    ): VisitPhotoResponse
}
